import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotResponsibility } from '../src/contracts/bot-responsibility.js';
import { ROUTING_POLICY_VERSION } from '../src/models/routing/policy.js';

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function open() {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-responsibility-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  server = await createHttpServer(app);
  return app.bots.list()[0]!;
}
async function read(botId: string): Promise<BotResponsibility> {
  const response = await server.inject(`/api/bots/${botId}/details`);
  expect(response.statusCode).toBe(200);
  return response.json().responsibility;
}

test('details projects only this bot facts and reading never writes or reserves requests', async () => {
  const bot = await open();
  const other = app.bots.create({ name: '另一个助手' }, 'other').bot;
  expect(await read(bot.botId)).toEqual({ goals: [], goalsOmitted: 0, pendingCount: 0, unseenCount: 0 });
  const task = app.tasks.send(bot.botId, '整理进展', 'own');
  app.tasks.finish(task.taskId, 'succeeded', '# 进展\n\n- 甲\n- 乙\n- 丙');
  const saved = app.deliverables.setSaved(app.tasks.get(task.taskId), true);
  const goal = app.goals.create({
    botId: bot.botId, title: '持续核对进展', doneWhen: '你说停', deliverable: '一页纸', nextStep: '核对来源',
    sourceTaskId: task.taskId,
  }, 'goal');
  app.goals.act(goal.goalId, goal.revision, 'pause');
  app.tasks.send(other.botId, '另一个助手的秘密', 'other-task');
  const events = app.store.latestEventSeq();
  const before = app.store.db.prepare('SELECT COUNT(*) AS n FROM calls').get();
  const summary = await read(bot.botId);
  expect(summary).toMatchObject({
    goals: [{ goalId: goal.goalId, title: goal.title, status: 'paused' }], goalsOmitted: 0,
    latestTask: { taskId: task.taskId, status: 'succeeded', simulation: true, waiting: false },
    latestSaved: { id: saved.id, title: saved.title, version: 1 },
  });
  expect(JSON.stringify(summary)).not.toMatch(/history|botSnapshot|response|另一个助手的秘密/);
  expect(app.store.latestEventSeq()).toBe(events);
  expect(app.store.db.prepare('SELECT COUNT(*) AS n FROM calls').get()).toEqual(before);
  expect((await server.inject('/api/bots/missing/details')).statusCode).toBe(404);
});

test.each([
  { name: 'automatic route without legacy model', model: undefined, routed: true, simulation: false },
  { name: 'automatic route with legacy simulation model', model: 'simulation', routed: true, simulation: false },
  { name: 'legacy live model', model: 'chatgpt', routed: false, simulation: false },
  { name: 'legacy simulation model', model: 'simulation', routed: false, simulation: true },
  { name: 'empty route without legacy model', model: undefined, routed: false, simulation: true },
] as const)('details labels latest task and saved result consistently for $name', async ({ model, routed, simulation }) => {
  const bot = await open();
  const task = app.tasks.send(bot.botId, '核对路由标签', 'route-label');
  app.tasks.patch(task.taskId, {
    model: model ? { mode: model, providerId: 'synthetic', modelId: 'synthetic-model' } : undefined,
    modelRoute: {
      tier: 'fast', policyVersion: ROUTING_POLICY_VERSION, routedAt: '2026-10-28T01:00:00Z',
      candidates: routed ? [{ providerId: 'synthetic', modelId: 'synthetic-model', subscription: false, crossTier: false }] : [],
    },
  });
  expect(app.tasks.get(task.taskId).model?.mode).toBe(model);
  app.tasks.finish(task.taskId, 'succeeded', '# 路由标签验收\n\n- 甲\n- 乙\n- 丙');
  const saved = app.deliverables.setSaved(app.tasks.get(task.taskId), true);
  expect(await read(bot.botId)).toMatchObject({
    latestTask: { taskId: task.taskId, simulation }, latestSaved: { id: saved.id, taskId: task.taskId, simulation },
  });
});

test('latest failed task stays failed beside an older saved result; recalled and excluded results leave the summary', async () => {
  const bot = await open();
  const first = app.tasks.send(bot.botId, '旧成果', 'first');
  app.tasks.finish(first.taskId, 'succeeded', '# 旧成果\n\n- 甲\n- 乙\n- 丙');
  app.deliverables.setSaved(app.tasks.get(first.taskId), true);
  const failed = app.tasks.send(bot.botId, '新的请求失败了', 'failed');
  app.tasks.finish(failed.taskId, 'failed');
  app.tasks.patch(failed.taskId, { createdAt: '2090-01-01T00:00:00Z' });
  expect(await read(bot.botId)).toMatchObject({
    latestTask: { taskId: failed.taskId, status: 'failed' }, latestSaved: { taskId: first.taskId },
  });
  app.deliverables.setSaved(app.tasks.get(first.taskId), false);
  expect((await read(bot.botId)).latestSaved).toBeUndefined();
  app.tasks.patch(failed.taskId, { messageRecalledAt: new Date().toISOString() });
  expect((await read(bot.botId)).latestTask?.taskId).toBe(first.taskId);
});

test('pending questions and unseen routine results reuse existing projections and clear after user handling', async () => {
  const bot = await open();
  const task = app.tasks.send(bot.botId, '核对前先问我', 'question');
  app.tasks.finish(task.taskId, 'succeeded', '请回答卡片。');
  const asked = app.questions.ask(task.taskId, {
    title: '哪一周？', questions: [{ id: 'week', prompt: '范围', kind: 'choice', options: ['本周', '上周'] }],
  });
  expect(asked).toHaveProperty('questionId');
  expect(await read(bot.botId)).toMatchObject({
    pendingCount: 1, latestTask: { waiting: true }, nextPending: { label: '提问', summary: '哪一周？', group: false },
  });
  if (!('questionId' in asked)) throw new Error('missing question');
  app.questions.dismiss(asked.questionId, 1);
  const run = app.tasks.send(bot.botId, '定时研究', 'routine');
  app.tasks.patch(run.taskId, { origin: 'routine' });
  app.tasks.finish(run.taskId, 'failed');
  expect((await read(bot.botId)).unseenCount).toBe(app.notifications.unseenByBot()[bot.botId]);
  expect((await read(bot.botId)).unseenCount).toBe(1);
  app.notifications.markSeen(bot.botId);
  expect(await read(bot.botId)).toMatchObject({ pendingCount: 0, unseenCount: 0 });
});

test('details bounds goal and request previews while preserving omitted counts and current plan facts', async () => {
  const bot = await open();
  const task = app.tasks.send(bot.botId, '核对公开来源。'.repeat(100), 'long-request');
  for (let index = 0; index < 5; index++) {
    app.goals.create({
      botId: bot.botId, title: `目标 ${index}`, doneWhen: '你说停', deliverable: '一页纸', nextStep: '核对来源',
      sourceTaskId: task.taskId,
    }, `goal-${index}`);
  }
  const plan = app.workspace.createRoutine(bot.botId, {
    name: '核对计划', prompt: '核对公开来源', intervalMinutes: 60, requestId: 'plan',
  });
  const summary = await read(bot.botId);
  expect(summary.goals).toHaveLength(3);
  expect(summary.goalsOmitted).toBe(2);
  expect(summary.latestTask?.prompt).toHaveLength(120);
  expect(summary.latestTask?.prompt).toMatch(/…$/u);
  const details = (await server.inject(`/api/bots/${bot.botId}/details`)).json();
  expect(details.routines).toContainEqual(expect.objectContaining({ id: plan.id, nextRunAt: plan.nextRunAt, paused: false }));
  app.workspace.setRoutine(bot.botId, plan.id, true);
  expect((await server.inject(`/api/bots/${bot.botId}/details`)).json().routines[0].paused).toBe(true);
});

test('same-millisecond tasks use admission order so a newer failure cannot be hidden by an older success', async () => {
  const bot = await open();
  const task = app.tasks.send(bot.botId, '准备结果', 'same-time');
  app.tasks.finish(task.taskId, 'succeeded', '旧回复');
  const original = app.tasks.get(task.taskId);
  const createdAt = '2090-01-01T00:00:00Z';
  app.store.put('task', 'z-older-success', { ...original, taskId: 'z-older-success', createdAt });
  app.store.put('task', 'a-newer-failure', {
    ...original, taskId: 'a-newer-failure', createdAt, status: 'failed', response: undefined,
  });
  expect((await read(bot.botId)).latestTask).toMatchObject({ taskId: 'a-newer-failure', status: 'failed' });
});

test('details skips hidden or unrelated sources without loading every task snapshot', async () => {
  const bot = await open();
  const first = app.tasks.send(bot.botId, '能看见的记录', 'first');
  app.tasks.finish(first.taskId, 'succeeded', '# 之前的成果');
  const original = app.tasks.get(first.taskId);
  const saved = app.deliverables.setSaved(original, true);
  const at = '2090-01-01T00:00:00.000Z';
  const patches = [
    { origin: 'summary' }, { messageRecalledAt: at }, { botId: 'other' }, { status: 'failed', origin: 'summary' },
  ];
  for (const [index, patch] of patches.entries()) {
    const taskId = `hidden-${index}`;
    app.store.put('task', taskId, { ...original, taskId, createdAt: at, ...patch });
    app.store.put('deliverable', `dlv:${taskId}`, { ...saved, id: `dlv:${taskId}`, taskId, createdAt: at, title: '无关成果' });
  }
  app.store.put('deliverable', 'dlv:missing', { ...saved, id: 'dlv:missing', taskId: 'missing', createdAt: at });
  const history = vi.spyOn(app.tasks, 'list');
  expect(await read(bot.botId)).toMatchObject({
    latestTask: { taskId: first.taskId }, latestSaved: { id: saved.id, taskId: first.taskId, title: saved.title },
  });
  expect(history).not.toHaveBeenCalled();
});
