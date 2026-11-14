import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';
import { taskDelegations } from '../src/contracts/domain.js';
import { groupConversationId } from '../src/contracts/group-chat.js';

/**
 * Group chat SIGKILL drills (design 8.3). The seed host sends one group message @-mentioning two members and stops
 * itself at the kill point; the test kills it there and a second host recovers from the same directory.
 * K1 message admitted, host not yet asked · K2 first member admitted · K3 first replied, second admitted ·
 * K4 stop intent saved, run not yet stopped · K5 host's closing request in flight.
 * The message carries a file given in the group, so every point also shows the file is consumed once and frozen.
 */
const [mode, dataDir, point, expectedParentTaskId = '', groupId = ''] = process.argv.slice(2);
if (mode !== 'seed' && mode !== 'recover') throw new Error('Expected seed or recover mode');
if (!['K1', 'K2', 'K3', 'K4', 'K5'].includes(point ?? '')) throw new Error('Expected a kill point K1–K5');
const CONTENT = '整理今天的纪要并核对风险';
const REQUEST_ID = 'drill-group-message';
const FILE = { requestId: 'drill-group-file', fileName: '演练纪要.txt', content: '校验码 GA-K-演练附件' };
// Enough dispatcher ticks for a stopped family to be scheduled again if anything were wrong.
const SETTLE_MS = 300;
let app: Application;

function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error('Group chat worker requires an IPC parent'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}
async function freeze(parentTaskId: string): Promise<never> {
  const parent = app.tasks.get(parentTaskId);
  const childTaskIds = taskDelegations(parent).map(receipt => receipt.childTaskId);
  await send({ event: 'boundary', point, parentTaskId, groupId: parent.groupId, childTaskIds });
  // Stop the whole host before any other tick moves the durable boundary; the test kills it here.
  process.kill(process.pid, 'SIGSTOP');
  return new Promise<never>(() => {});
}

const requests = new Map<string, number>();
const seedHooks: TestHooks = {
  afterConversation: async runId => {
    if (point === 'K1' && app.tasks.get(runId).origin === 'group') await freeze(runId);
  },
  afterHandoffAdmitted: async parentTaskId => {
    const admitted = taskDelegations(app.tasks.get(parentTaskId)).length;
    if ((point === 'K2' && admitted === 1) || (point === 'K3' && admitted === 2)) await freeze(parentTaskId);
    if (point === 'K4' && admitted === 1) {
      await app.cancelTask(parentTaskId);
      await new Promise<void>(() => {});
    }
  },
  afterCancelIntent: async taskId => {
    if (point === 'K4' && app.tasks.get(taskId).origin === 'group') await freeze(taskId);
  },
  beforeFauxReply: async runId => {
    if (point !== 'K5' || app.tasks.get(runId).origin !== 'group') return;
    const count = (requests.get(runId) ?? 0) + 1;
    requests.set(runId, count);
    if (count === 2) await freeze(runId);
  },
};

app = await openApplication({ dataDir, delayMs: 30, testSimulation: true, testHooks: mode === 'seed' ? seedHooks : {} });
// The dispatcher's timer does not hold the process open; members admitted later need it to keep ticking.
const alive = setInterval(() => {}, 1000);
try {
  if (mode === 'seed') {
    const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'drill-meeting').bot;
    const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'drill-research').bot;
    const group = app.groups.create({ name: '演练群', memberBotIds: [meeting.botId, research.botId], requestId: 'drill-group' });
    const file = await app.library.attach(group.hostBotId, FILE, group.groupId);
    app.groups.send(group.groupId, {
      content: CONTENT, mentions: [meeting.botId, research.botId], clientRequestId: REQUEST_ID, attachmentIds: [file.id],
    });
  } else {
    // The same request as the lost one, file id included: the user's replay after the host came back.
    const attachmentIds = (app.tasks.get(expectedParentTaskId).libraryContext ?? []).filter(note => note.attachment).map(note => note.id);
    const resent = app.groups.send(groupId, {
      content: CONTENT, mentions: app.groups.get(groupId).memberBotIds, clientRequestId: REQUEST_ID, attachmentIds,
    });
    const parent = await app.waitForTask(expectedParentTaskId, 10_000);
    await delay(SETTLE_MS);
    const children = app.tasks.children(parent.taskId);
    const family = [parent.taskId, ...children.map(child => child.taskId)];
    const product = new DatabaseSync(join(dataDir, 'product.sqlite'), { readOnly: true });
    const marks = family.map(() => '?').join(',');
    const calls = product.prepare(`SELECT run_id,status FROM calls WHERE run_id IN (${marks}) ORDER BY rowid`).all(...family);
    const outbox = product.prepare(`SELECT run_id,state FROM outbox WHERE run_id IN (${marks}) ORDER BY rowid`).all(...family);
    product.close();
    const messages = app.store.chat(groupConversationId(groupId)).filter(m => m.role !== 'system')
      .map(({ taskId, role }) => ({ taskId, role }));
    const memberChats = children.map(child => app.store.chat(child.botId).length);
    const groupTasks = app.groups.runs(groupId).filter(task => task.origin === 'group').length;
    const pendingFiles = app.library.groupAttachments(groupId).length;
    const evidence = {
      event: 'recovered', resentTaskId: resent.taskId, parent: app.tasks.get(parent.taskId), children, calls, outbox, messages,
      memberChats, groupTasks, pendingFiles,
    };
    await app.close();
    await send(evidence);
    clearInterval(alive);
    process.disconnect?.();
  }
} catch (error) {
  clearInterval(alive);
  await app.close();
  throw error;
}
