import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import { groupConversationId } from '../src/contracts/group-chat.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';

/**
 * SIGKILL drills for #28 in a group (AGENTS: worker + SIGKILL at the boundary). The seed host stops itself once the
 * follow-up message is admitted and before its run starts; the test kills it there, and a second host reopens the
 * same directory and the user's lost request is sent again with the same request id.
 * answer: the host asked a question card; the answer posts the asking message again in the group.
 * rework: 继续修改 of a member's saved result; the author's reply is that result's next version.
 */
const [mode, dataDir] = process.argv.slice(2);
const MODES = ['seed-answer', 'recover-answer', 'seed-rework', 'recover-rework'];
if (!MODES.includes(mode ?? '') || !dataDir) throw new Error(`Expected one of ${MODES.join(', ')} and a data dir`);
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const ASK = {
  title: '整理前需要确认', questions: [{ id: 'week', prompt: '整理哪一周？', kind: 'choice', options: ['本周', '上周'] }],
};
const ANSWER = { answers: { week: '本周' }, expectedRevision: 1, requestId: 'drill-answer' };
const REWORK_REQUEST = 'drill-rework';
const REWORK_CONTENT = '@会议助手 加上风险';
const WAIT_MS = 10_000;
let app: Application;

function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error('Group drafts worker requires an IPC parent'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}
async function freeze(taskId: string): Promise<never> {
  await send({ event: 'boundary', taskId });
  // Stop the whole host before any other tick moves the durable boundary; the test kills it here.
  process.kill(process.pid, 'SIGSTOP');
  return new Promise<never>(() => {});
}

// The answer drill needs a model that asks; the provider id stays the same across hosts, as frozen on the tasks.
const handle = fauxProvider({
  provider: 'fake-group-drill',
  models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
});
if (mode === 'seed-answer') {
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('ask_user', ASK, { id: 'drill-ask' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('请先回答卡片。')),
  ]);
}
if (mode === 'recover-answer') handle.appendResponses([fauxAssistantMessage(fauxText('本周进展：发布排期已定。'))]);

const hooks: TestHooks = {
  afterConversation: async runId => {
    const task = app.tasks.get(runId);
    if (mode === 'seed-answer' && task.origin === 'group' && task.userAnswers) await freeze(runId);
    if (mode === 'seed-rework' && task.origin === 'group' && task.groupReworks) await freeze(runId);
  },
};
const answering = mode.endsWith('answer');
app = await openApplication({
  dataDir, delayMs: 1, testSimulation: true, ...(mode.startsWith('seed') ? { testHooks: hooks } : {}),
  ...(answering ? { testProviders: [handle.provider] } : {}),
});
const alive = setInterval(() => {}, 1000);
const group = () => app.groups.list()[0];
try {
  if (mode === 'seed-answer') {
    const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'drill-meeting').bot;
    const created = app.groups.create({ name: '演练群', memberBotIds: [meeting.botId], requestId: 'drill-group' });
    const asked = app.groups.send(created.groupId, { content: '整理本周进展', clientRequestId: 'drill-ask-message' });
    await app.waitForTask(asked.taskId, WAIT_MS);
    const [card] = app.questions.listForGroup(created.groupId);
    app.questions.answer(card.questionId, ANSWER);
  } else if (mode === 'recover-answer') {
    const groupId = group().groupId;
    const [card] = app.questions.listForGroup(groupId);
    // The user's answer whose response was lost, sent again.
    const replay = app.questions.answer(card.questionId, ANSWER).task;
    const followUp = await app.waitForTask(replay.taskId, WAIT_MS);
    const runs = app.groups.runs(groupId);
    await send({
      event: 'recovered', followUp, card: app.questions.get(card.questionId),
      answered: runs.filter(task => task.userAnswers).map(task => task.taskId),
      userMessages: app.store.chat(groupConversationId(groupId)).filter(m => m.role === 'user').map(m => m.taskId),
      hostChat: app.store.chat(group().hostBotId).length,
    });
  } else if (mode === 'seed-rework') {
    const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'drill-meeting').bot;
    const created = app.groups.create({ name: '演练群', memberBotIds: [meeting.botId], requestId: 'drill-group' });
    const first = app.groups.send(created.groupId, {
      content: '@会议助手 写一版周报', mentions: [meeting.botId], clientRequestId: 'drill-first',
    });
    await app.waitForTask(first.taskId, WAIT_MS);
    const [member] = app.tasks.children(first.taskId);
    const result = app.deliverables.setSaved(app.tasks.get(member.taskId), true);
    app.groups.send(created.groupId, {
      content: REWORK_CONTENT, mentions: [meeting.botId], clientRequestId: REWORK_REQUEST, revisionOf: result.id,
    });
  } else {
    const { groupId, memberBotIds } = group();
    const [result] = app.store.listWhere<Deliverable>('deliverable', { botId: memberBotIds[0] });
    const replay = app.groups.send(groupId, {
      content: REWORK_CONTENT, mentions: memberBotIds, clientRequestId: REWORK_REQUEST, revisionOf: result.id,
    });
    const parent = await app.waitForTask(replay.taskId, WAIT_MS);
    const children = app.tasks.children(parent.taskId);
    const next = children.map(child => app.deliverables.setSaved(app.tasks.get(child.taskId), true));
    await send({
      event: 'recovered', parent, children, first: result, next,
      reworks: app.groups.runs(groupId).filter(task => task.groupReworks).map(task => task.taskId),
      versions: app.deliverables.versions(result.id).map(d => ({ id: d.id, version: d.version, previousId: d.previousId })),
    });
  }
  if (mode.startsWith('recover')) {
    clearInterval(alive);
    await app.close();
    process.disconnect?.();
  }
} catch (error) {
  clearInterval(alive);
  await app.close();
  throw error;
}
