import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProposalCard } from '../web/src/ProposalCard';
import { GOAL_CONTEXT_CHARACTERS, GOAL_CONTEXT_MAX, GOAL_FIELD_MAX } from '../src/contracts/goals.js';
import { eventsTouch } from '../web/src/events';

// R7-01 (entry: direction A, 2026-10-27): "帮我持续推进这件事" becomes a goal the user confirms on a card. A goal
// keeps who owns it, when it is done, what each delivery is and the next step; only the user changes its state.
// Its assistant's later tasks carry the goals that are still open, so the work is picked up without repeating them.
const GOAL = {
  title: '跟进 AI 编程助手的进展',
  doneWhen: '你说停，或到 12 月 31 日',
  deliverable: '每周一页纸：本周变化、对你的影响、来源',
  nextStep: '先做第 1 期给你看',
};
const ASK = '帮我持续跟进 AI 编程助手的进展，每周一出一页纸，直到我说停';

let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-goals-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function open(): Promise<Application> {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  return app;
}

function research(application: Application) {
  return application.bots.create({ name: '研究助手', purpose: '核对来源与待核项' }, 'research').bot;
}

function proposed(result: ReturnType<Application['proposals']['proposeGoal']>): string {
  expect(result).toMatchObject({ proposed: true });
  return 'proposalId' in result ? result.proposalId : '';
}

test('a goal is only a card until the user confirms; confirming twice makes one goal', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  const id = proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL }));
  expect(application.proposals.get(id)).toMatchObject({ tool: 'create_goal', summary: `新目标：${GOAL.title}`, args: GOAL });
  expect(application.goals.list()).toEqual([]);
  expect(application.proposals.confirm(id, 'c1').result?.summary).toBe(`已创建目标「${GOAL.title}」`);
  application.proposals.confirm(id, 'c2');
  expect(application.goals.list()).toEqual([
    expect.objectContaining({ ...GOAL, botId: bot.botId, status: 'active', revision: 1, sourceTaskId: task.taskId }),
  ]);
});

test('a goal card waits in 待处理 under the name the card itself shows, 目标提议', async () => {
  const application = await open();
  const task = application.tasks.send(research(application).botId, ASK, 'k1');
  proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL }));
  const server = await createHttpServer(application);
  try {
    const items = (await server.inject({ method: 'GET', url: '/api/pending' })).json().items;
    expect(items).toEqual([expect.objectContaining({ kind: 'proposal', label: '目标提议', summary: `新目标：${GOAL.title}` })]);
  } finally {
    await server.close();
  }
});

// Like 待处理: a goal is listed while its assistant is in the rail, and comes back when the assistant is restored.
test('an archived assistant\'s goals leave the list and take no plans until it is restored', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const [goal] = application.goals.list();
  const weekly = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['09:00'] };
  const plan = application.workspace.applyRoutineAction(bot.botId, {
    action: 'create', name: '每周一页纸', prompt: '整理本周变化', schedule: weekly,
  }, 'p1').routineId ?? '';
  const server = await createHttpServer(application);
  try {
    const listed = async () => (await server.inject({ method: 'GET', url: '/api/goals' })).json().goals;
    application.bots.beginArchive(bot.botId);
    application.bots.finishArchive(bot.botId);
    expect(await listed()).toEqual([]);
    expect(() => application.goals.link(goal.goalId, 1, plan, true)).toThrow('请先恢复归档 Bot');
    application.bots.restore(bot.botId);
    expect(await listed()).toEqual([expect.objectContaining({ goalId: goal.goalId })]);
    expect(application.goals.link(goal.goalId, 1, plan, true).routineIds).toEqual([plan]);
  } finally {
    await server.close();
  }
});

test('only a lasting request typed by the user makes a goal card, one per turn', async () => {
  const application = await open();
  const bot = research(application);
  const once = application.tasks.send(bot.botId, '查一下 AI 编程助手最近的新闻', 'k1');
  expect(application.proposals.proposeGoal(once.taskId, { instruction: '查一下 AI 编程助手最近的新闻', ...GOAL }))
    .toMatchObject({ rejected: true, reason: '用户没有要求持续推进，不能创建目标；这次的事直接做即可' });
  const task = application.tasks.send(bot.botId, ASK, 'k2');
  expect(application.proposals.proposeGoal(task.taskId, { instruction: '随便', ...GOAL })).toMatchObject({ rejected: true });
  const first = proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL }));
  expect(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })).toMatchObject({ proposalId: first });
  expect(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL, title: '另一个目标' }))
    .toMatchObject({ rejected: true });
});

test.each([
  ['不要持续跟进这件事，只查今天新闻', '持续跟进这件事'],
  ['翻译这句话“帮我持续跟进市场变化”', '帮我持续跟进市场变化'],
  ['解释每周报告和一次报告的区别', '每周'],
  ['请帮我讨论持续跟进市场变化的方案', '持续跟进市场变化'],
  ['只给持续跟进的建议，不要实际操作', '持续跟进'],
  ['帮我持续跟进市场变化，但不要创建目标', '持续跟进市场变化'],
  ['帮我持续跟进市场变化，但不要新建任何目标', '持续跟进市场变化'],
])('the full request blocks a goal card even when its excerpt sounds ongoing: %s', async (prompt, instruction) => {
  const application = await open();
  const task = application.tasks.send(research(application).botId, prompt, 'negative-goal');
  expect(application.proposals.proposeGoal(task.taskId, { instruction, ...GOAL })).toMatchObject({ rejected: true });
  expect(application.proposals.listForTask(task.taskId)).toEqual([]);
});

test.each(['complete', 'end'] as const)('goal events carry their bot and committed revision through %s', async finalAction => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  const after = application.store.latestEventSeq();
  const proposal = proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL }));
  application.proposals.confirm(proposal, 'confirm');
  application.proposals.confirm(proposal, 'confirm-replay');
  const [goal] = application.goals.list();
  const plan = application.workspace.createRoutine(bot.botId, {
    name: '周报', prompt: '整理变化', intervalMinutes: 60, requestId: 'plan',
  });
  const notifications: number[] = [];
  const unsubscribe = application.store.onEvent(() => notifications.push(application.goals.get(goal.goalId).revision));
  application.goals.link(goal.goalId, 1, plan.id, true);
  application.goals.act(goal.goalId, 2, 'pause');
  expect(() => application.goals.act(goal.goalId, 2, 'resume')).toThrow('目标已更新');
  application.goals.act(goal.goalId, 3, 'resume');
  application.goals.link(goal.goalId, 4, plan.id, false);
  application.goals.act(goal.goalId, 5, finalAction);
  unsubscribe();
  const events = application.store.eventsAfter(after).filter(event => event.type === 'goal.updated');
  expect(events.map(event => event.data)).toEqual([
    { goalId: goal.goalId, revision: 1, status: 'active' },
    { goalId: goal.goalId, revision: 2, status: 'active' },
    { goalId: goal.goalId, revision: 3, status: 'paused' },
    { goalId: goal.goalId, revision: 4, status: 'active' },
    { goalId: goal.goalId, revision: 5, status: 'active' },
    { goalId: goal.goalId, revision: 6, status: finalAction === 'complete' ? 'done' : 'ended' },
  ]);
  expect(events.every(event => event.botId === bot.botId)).toBe(true);
  expect(eventsTouch(events, { botId: bot.botId })).toBe(true);
  expect(eventsTouch(events, { botId: 'other-bot' })).toBe(false);
  expect(notifications).toEqual([2, 3, 4, 5, 6]);
  const server = await createHttpServer(application);
  try {
    expect((await server.inject({ method: 'GET', url: '/api/goals' })).json().goals)
      .toEqual([expect.objectContaining({
        goalId: goal.goalId, status: finalAction === 'complete' ? 'done' : 'ended', revision: 6, routineIds: [],
      })]);
  } finally {
    await server.close();
  }
});

test.each(['不要修改其他计划', '不要创建定时计划', '不要新建助手'])(
  'an affirmative ongoing request still makes a goal when an unrelated action is forbidden: %s', async constraint => {
    const application = await open();
    const prompt = `${ASK}，${constraint}`;
    const task = application.tasks.send(research(application).botId, prompt, 'positive-goal');
    proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL }));
  },
);

test('pausing, resuming, completing and ending need the current revision; an archived assistant\'s goal waits', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const [goal] = application.goals.list();
  expect(() => application.goals.act(goal.goalId, 9, 'pause')).toThrow('目标已更新');
  expect(application.goals.act(goal.goalId, 1, 'pause')).toMatchObject({ status: 'paused', revision: 2 });
  expect(application.goals.act(goal.goalId, 2, 'resume')).toMatchObject({ status: 'active', revision: 3 });
  application.bots.beginArchive(bot.botId);
  application.bots.finishArchive(bot.botId);
  expect(() => application.goals.act(goal.goalId, 3, 'end')).toThrow('请先恢复归档 Bot');
  application.bots.restore(bot.botId);
  const ended = application.goals.act(goal.goalId, 3, 'end');
  expect(ended).toMatchObject({ status: 'ended', revision: 4 });
  expect(ended.settledAt).toBeDefined();
  expect(() => application.goals.act(goal.goalId, 4, 'resume')).toThrow('目标已结束');
});

test('an assistant\'s tasks carry its open goals, frozen; paused and finished ones are left out', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const [goal] = application.goals.list();
  const next = application.tasks.send(bot.botId, '出第 1 期', 'k2');
  expect(next.goalContext).toEqual([{ goalId: goal.goalId, revision: 1, ...GOAL }]);
  application.goals.act(goal.goalId, 1, 'pause');
  expect(application.tasks.get(next.taskId).goalContext).toHaveLength(1);
  expect(application.tasks.send(bot.botId, '再看看', 'k3').goalContext).toBeUndefined();
  const main = application.bots.list().find(b => b.isMain);
  expect(application.tasks.send(main?.botId ?? '', '你好', 'k4').goalContext).toBeUndefined();
  const text = buildConversationInstructions({
    task: next, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
  });
  expect(text).toContain('goalContext');
});

test('a task carries at most the newest few open goals, within a character budget', async () => {
  const application = await open();
  const bot = research(application);
  const asked = application.tasks.send(bot.botId, ASK, 'k0');
  const make = (index: number, long: boolean) => {
    const goal = application.goals.create({
      botId: bot.botId, title: `目标 ${index}`, doneWhen: long ? '完'.repeat(GOAL_FIELD_MAX) : '你说停',
      deliverable: long ? '交'.repeat(GOAL_FIELD_MAX) : '一页纸', nextStep: long ? '步'.repeat(GOAL_FIELD_MAX) : '第 1 期',
      sourceTaskId: asked.taskId,
    }, `g${index}`);
    // Made within one millisecond; a later index is the more recently changed goal.
    const updatedAt = new Date(Date.UTC(2026, 9, 27, 0, 0, index)).toISOString();
    application.store.put('goal', goal.goalId, { ...goal, updatedAt });
  };
  for (let index = 1; index <= GOAL_CONTEXT_MAX + 2; index++) make(index, false);
  const first = application.tasks.send(bot.botId, '推进一下', 'k1');
  const short = first.goalContext ?? [];
  expect(short.map(goal => goal.title)).toEqual(
    Array.from({ length: GOAL_CONTEXT_MAX }, (_, i) => `目标 ${GOAL_CONTEXT_MAX + 2 - i}`),
  );
  // The model is told how many it was not given, so it can send the user to the panel instead of guessing.
  expect(first.goalsOmitted).toBe(2);
  const text = buildConversationInstructions({
    task: first, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
  });
  expect(text).toContain('另有 2 个进行中的目标未列出，用户提到时请其在目标面板查看');
  expect(text).toContain('第一步（创建时写的）');
  expect(asked).not.toHaveProperty('goalsOmitted');
  for (let index = 10; index < 10 + GOAL_CONTEXT_MAX; index++) make(index, true);
  const long = application.tasks.send(bot.botId, '再推进', 'k2').goalContext ?? [];
  const characters = long.reduce((sum, goal) => sum + goal.title.length + goal.doneWhen.length
    + goal.deliverable.length + goal.nextStep.length, 0);
  expect(long.length).toBeGreaterThan(0);
  expect(long.length).toBeLessThan(GOAL_CONTEXT_MAX);
  expect(characters).toBeLessThanOrEqual(GOAL_CONTEXT_CHARACTERS);
});

test('only the assistant\'s own chat gets the goal tool, and the model is told a goal starts only on the card', async () => {
  const application = await open();
  const bot = research(application);
  const chat = application.tasks.send(bot.botId, ASK, 'k1');
  const names = ['propose_goal'];
  const context = { live: true, searchAvailable: false };
  expect(visibleToolNames(chat, context, names).has('propose_goal')).toBe(true);
  for (const origin of ['delegation', 'routine', 'group'] as const) {
    expect(visibleToolNames({ ...chat, origin }, context, names).size).toBe(0);
  }
  const text = buildConversationInstructions({
    task: chat, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: names,
  });
  expect(text).toContain('propose_goal');
  expect(text).toContain('点“创建目标”后');
});

test('recurring deliverables with an end condition are not an implicit request for a timed job', async () => {
  const application = await open();
  const bot = research(application);
  const question = '持续跟进竞品，每周一页纸，到年底为止';
  const task = application.tasks.send(bot.botId, question, 'ongoing');
  const prompt = buildConversationInstructions({
    task, live: true, allowedCreate: false, allowedRoutine: true, allowedDelegate: false,
    toolNames: ['manage_routine', 'propose_goal', 'ask_user'],
  });
  expect(prompt).toContain('只调用 propose_goal');
  expect(prompt).toContain('保留相对截止条件');
  expect(prompt).toContain('明确要求定时');
});

test('over HTTP goals are listed and acted on with their revision', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const server = await createHttpServer(application);
  try {
    const listed = (await server.inject({ method: 'GET', url: '/api/goals' })).json().goals;
    expect(listed).toEqual([expect.objectContaining({ title: GOAL.title, botId: bot.botId, status: 'active' })]);
    const goalId = listed[0].goalId;
    const act = (action: string, expectedRevision: number) =>
      server.inject({ method: 'POST', url: `/api/goals/${goalId}/actions`, payload: { action, expectedRevision } });
    const link = (payload: object) => server.inject({ method: 'POST', url: `/api/goals/${goalId}/routines`, payload });
    expect((await link({ routineId: 'missing', linked: true, expectedRevision: 1 })).statusCode).toBe(404);
    expect((await act('pause', 9)).statusCode).toBe(409);
    expect((await act('complete', 1)).json()).toMatchObject({ status: 'done', revision: 2 });
    expect((await act('delete', 2)).statusCode).toBe(400);
    expect((await link({ routineId: 'missing', linked: true, expectedRevision: 2 })).statusCode).toBe(409);
  } finally {
    await server.close();
  }
});

test('a turn that read something first gets no goal card', async () => {
  const application = await open();
  const bot = research(application);
  const read = application.tasks.send(bot.botId, `${ASK}，参考这个网页`, 'k2');
  application.store.put('task-step', `${read.taskId}:w1`, {
    taskId: read.taskId, toolCallId: 'w1', toolName: 'web_fetch', label: '读取网页', status: 'succeeded', startedAt: new Date().toISOString(),
  });
  expect(application.proposals.proposeGoal(read.taskId, { instruction: ASK, ...GOAL }))
    .toMatchObject({ rejected: true, reason: '本轮已经读取过网页、资料或其他内容，目标请在单独一条消息里提出' });
});

test('the goal card shows what the goal is, when it is done, each delivery and the first step, and confirms as 创建目标', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  const id = proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL }));
  const html = renderToStaticMarkup(createElement(ProposalCard, {
    proposal: application.proposals.get(id), async onConfirm() {}, async onDismiss() {},
  }));
  expect(html).toContain('目标提议');
  expect(html).toContain(`新目标：${GOAL.title}`);
  expect(html).toContain(`完成条件：${GOAL.doneWhen}`);
  expect(html).toContain(`每次交付：${GOAL.deliverable}`);
  expect(html).toContain(`第一步：${GOAL.nextStep}`);
  expect(html).toContain('>创建目标<');
});

test('a goal links its own assistant\'s plans; pausing or ending pauses them, resuming brings back those it paused', async () => {
  const application = await open();
  const bot = research(application);
  const other = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'weekly').bot;
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const [goal] = application.goals.list();
  const weekly = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['09:00'] };
  const make = (botId: string, name: string, key: string) =>
    application.workspace.applyRoutineAction(botId, { action: 'create', name, prompt: name, schedule: weekly }, key);
  const plan = make(bot.botId, '每周一页纸', 'p1');
  const already = make(bot.botId, '旧计划', 'p2');
  const foreign = make(other.botId, '周报', 'p3');
  expect(() => application.goals.link(goal.goalId, 1, foreign.routineId ?? '', true)).toThrow('计划不存在');
  const linked = application.goals.link(goal.goalId, 1, plan.routineId ?? '', true);
  application.goals.link(goal.goalId, linked.revision, already.routineId ?? '', true);
  application.workspace.setRoutine(bot.botId, already.routineId ?? '', true);
  const paused = (id?: string) => application.workspace.details(bot.botId).routines.find(r => r.id === id)?.paused;

  const stopped = application.goals.act(goal.goalId, 3, 'pause');
  expect(stopped.pausedRoutineIds).toEqual([plan.routineId]);
  expect([paused(plan.routineId), paused(already.routineId)]).toEqual([true, true]);
  const back = application.goals.act(goal.goalId, stopped.revision, 'resume');
  // The plan the user had paused themselves stays paused.
  expect([paused(plan.routineId), paused(already.routineId)]).toEqual([false, true]);
  expect(back.pausedRoutineIds).toEqual([]);
  application.goals.act(goal.goalId, back.revision, 'end');
  expect(paused(plan.routineId)).toBe(true);
  const otherPlans = application.workspace.details(other.botId).routines;
  expect(otherPlans.find(r => r.id === foreign.routineId)?.paused).toBe(false);
});

test('linking follows the goal\'s state, an ended goal takes no plans, and a plan that cannot resume stays the goal\'s', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const [goal] = application.goals.list();
  const weekly = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['09:00'] };
  const make = (name: string, key: string) =>
    application.workspace.applyRoutineAction(bot.botId, { action: 'create', name, prompt: name, schedule: weekly }, key).routineId ?? '';
  const first = make('每周一页纸', 'p1');
  const late = make('后加的计划', 'p2');
  const paused = (id: string) => application.workspace.details(bot.botId).routines.find(r => r.id === id)?.paused;
  const stopped = application.goals.act(goal.goalId, application.goals.link(goal.goalId, 1, first, true).revision, 'pause');

  // Ticked while the goal is paused: it pauses now and comes back with the goal.
  const withLate = application.goals.link(goal.goalId, stopped.revision, late, true);
  expect(paused(late)).toBe(true);
  expect(withLate.pausedRoutineIds).toEqual([first, late]);
  // Unticked while paused: the goal no longer holds it; the plan keeps its state for the user to resume.
  const without = application.goals.link(goal.goalId, withLate.revision, late, false);
  expect(without.pausedRoutineIds).toEqual([first]);
  expect(paused(late)).toBe(true);

  // A plan that cannot run again stays paused and stays the goal's, to come back on a later resume.
  const record = application.store.get<{ until?: string }>('bot-routine', first);
  application.store.put('bot-routine', first, { ...record, until: '2020-01-01' });
  const back = application.goals.act(goal.goalId, without.revision, 'resume');
  expect(paused(first)).toBe(true);
  expect(back.pausedRoutineIds).toEqual([first]);

  const ended = application.goals.act(goal.goalId, back.revision, 'end');
  expect(() => application.goals.link(goal.goalId, ended.revision, late, true)).toThrow('目标已结束');
});

test('a plan the user resumes and pauses again while the goal is paused is the user\'s; resuming the goal leaves it', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const [goal] = application.goals.list();
  const weekly = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['09:00'] };
  const make = (name: string, key: string) =>
    application.workspace.applyRoutineAction(bot.botId, { action: 'create', name, prompt: name, schedule: weekly }, key).routineId ?? '';
  const mine = make('我自己停的', 'p1');
  const edited = make('改过内容的', 'p2');
  const linked = application.goals.link(goal.goalId, application.goals.link(goal.goalId, 1, mine, true).revision, edited, true);
  const stopped = application.goals.act(goal.goalId, linked.revision, 'pause');
  application.workspace.setRoutine(bot.botId, mine, false);
  application.workspace.setRoutine(bot.botId, mine, true);
  // Editing what a paused plan does is not pausing or resuming it: the goal still brings it back.
  const revision = application.workspace.details(bot.botId).routines.find(r => r.id === edited)?.revision ?? 0;
  application.workspace.updateRoutine(bot.botId, edited, { prompt: '改过的内容' }, revision);
  application.goals.act(goal.goalId, stopped.revision, 'resume');
  const paused = (id: string) => application.workspace.details(bot.botId).routines.find(r => r.id === id)?.paused;
  expect([paused(mine), paused(edited)]).toEqual([true, false]);
});

test.each(['pause', 'resume', 'edit'] as const)(
  'an explicit %s while goal-paused preserves the right pause owner, including a same-state pause', async action => {
    const application = await open();
    const bot = research(application);
    const goal = application.goals.create({ botId: bot.botId, ...GOAL, sourceTaskId: 'source' }, 'goal');
    const plan = application.workspace.createRoutine(bot.botId, {
      name: '周报', prompt: '整理变化', intervalMinutes: 60, requestId: 'plan',
    });
    application.goals.link(goal.goalId, 1, plan.id, true);
    const stopped = application.goals.act(goal.goalId, 2, 'pause');
    if (action === 'edit') {
      application.workspace.updateRoutine(bot.botId, plan.id, { prompt: '整理最新变化' }, 2);
    } else {
      application.workspace.setRoutine(bot.botId, plan.id, action === 'pause');
    }
    const changed = application.store.get<{ pausedByGoal?: string }>('bot-routine', plan.id);
    expect(changed?.pausedByGoal).toBe(action === 'edit' ? goal.goalId : undefined);
    application.goals.act(goal.goalId, stopped.revision, 'resume');
    expect(application.workspace.details(bot.botId).routines.find(routine => routine.id === plan.id)?.paused)
      .toBe(action === 'pause');
  },
);

test('a plan belongs to one open goal at a time', async () => {
  const application = await open();
  const bot = research(application);
  const first = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(first.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const second = application.tasks.send(bot.botId, ASK, 'k2');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(second.taskId, {
    instruction: ASK, ...GOAL, title: '另一个目标',
  })), 'c2');
  const [one, two] = application.goals.list();
  const weekly = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['09:00'] };
  const plan = application.workspace.applyRoutineAction(bot.botId, {
    action: 'create', name: '共用', prompt: '共用', schedule: weekly,
  }, 'p1').routineId ?? '';
  application.goals.link(one.goalId, 1, plan, true);
  expect(() => application.goals.link(two.goalId, 1, plan, true)).toThrow(`已属于目标「${one.title}」`);
  // Once that goal is ended, the plan is free again.
  application.goals.act(one.goalId, 2, 'end');
  expect(application.goals.link(two.goalId, 1, plan, true).routineIds).toEqual([plan]);
});

// An upgrade adds no table and no migration step: goals are new records, and every field this change adds to plans
// and tasks is optional. Data written before it reopens as it was and the whole goal flow runs on it (2026-10-24
// lesson: run the main flow on records without the new fields).
test('data from before goals reopens without a migration, and the goal flow runs on its plan over HTTP', async () => {
  const first = await open();
  const bot = research(first);
  const weekly = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['09:00'] };
  const plan = first.workspace.applyRoutineAction(bot.botId, {
    action: 'create', name: '每周一页纸', prompt: '整理本周变化', schedule: weekly,
  }, 'p1').routineId ?? '';
  const earlier = first.tasks.send(bot.botId, '整理本周进展', 'k0');
  const version = first.store.schemaVersion();
  // Without a goal nothing new is written: the records are the shape an older build left.
  expect(first.store.get<Record<string, unknown>>('task', earlier.taskId)).not.toHaveProperty('goalContext');
  expect(first.store.get<Record<string, unknown>>('bot-routine', plan)).not.toHaveProperty('pausedByGoal');
  await first.close();
  app = undefined;

  const application = await open();
  expect(application.store.schemaVersion()).toBe(version);
  expect(application.goals.list()).toEqual([]);
  expect(buildConversationInstructions({
    task: application.tasks.get(earlier.taskId), live: true, allowedCreate: false, allowedRoutine: false,
    allowedDelegate: false, toolNames: [],
  })).not.toContain('goalContext');
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  application.proposals.confirm(proposed(application.proposals.proposeGoal(task.taskId, { instruction: ASK, ...GOAL })), 'c1');
  const server = await createHttpServer(application);
  try {
    const [goal] = (await server.inject({ method: 'GET', url: '/api/goals' })).json().goals;
    expect(goal).not.toHaveProperty('routineIds');
    const post = (path: string, payload: object) =>
      server.inject({ method: 'POST', url: `/api/goals/${goal.goalId}/${path}`, payload });
    const paused = () => application.workspace.details(bot.botId).routines.find(r => r.id === plan)?.paused;
    expect((await post('routines', { routineId: plan, linked: true, expectedRevision: 1 })).statusCode).toBe(200);
    expect((await post('actions', { action: 'pause', expectedRevision: 2 })).json()).toMatchObject({ status: 'paused' });
    expect(paused()).toBe(true);
    expect((await post('actions', { action: 'resume', expectedRevision: 3 })).json()).toMatchObject({ status: 'active' });
    expect(paused()).toBe(false);
    expect((await post('actions', { action: 'end', expectedRevision: 4 })).json()).toMatchObject({ status: 'ended' });
    expect(paused()).toBe(true);
  } finally {
    await server.close();
  }
});
