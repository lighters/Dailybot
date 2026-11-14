import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { GoalProgress } from '../src/contracts/goals.js';
import type { TaskRecord } from '../src/contracts/domain.js';

let dir: string;
let app: Application;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-goal-assignment-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
});
afterEach(async () => {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});
function setup() {
  const bot = app.bots.create({ name: '目标作者', purpose: '整理每期报告' }, 'bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '每期报告', prompt: '整理这期项目报告', intervalMinutes: 60, requestId: 'routine',
  });
  return { bot, routine };
}
function goal(botId: string, key = 'goal') {
  return app.goals.create({
    botId, title: key, doneWhen: '用户确认结束', deliverable: '每期报告', nextStep: '整理第一期', sourceTaskId: 'synthetic-source',
  }, key);
}
function linked(botId: string, routineId: string, key = 'goal') {
  const created = goal(botId, key);
  return app.goals.link(created.goalId, created.revision, routineId, true);
}
const report = '# 项目报告\n\n' + '这是用于核对任务归属、结果与修订链的合成报告。'.repeat(12);

for (const manual of [false, true]) {
  test(`${manual ? 'manual' : 'scheduled'} admission freezes the goal revision and replay ignores later reassignment`, () => {
    const { bot, routine } = setup();
    const first = linked(bot.botId, routine.id, 'first');
    const other = goal(bot.botId, 'second');
    const run = manual ? app.workspace.runRoutineNow(bot.botId, routine.id, 'run') : (() => {
      app.workspace.tick(Date.parse(routine.nextRunAt!));
      return app.tasks.list(bot.botId).find(task => task.routineExecution)!;
    })();
    expect(run.goalAssignment).toEqual({ goalId: first.goalId, revision: first.revision });
    expect(run.goalContext).toHaveLength(2);
    app.tasks.finish(run.taskId, 'succeeded', report);
    app.goals.link(first.goalId, first.revision, routine.id, false);
    const second = app.goals.link(other.goalId, other.revision, routine.id, true);
    const next = app.workspace.runRoutineNow(bot.botId, routine.id, 'next');
    expect(next.goalAssignment).toEqual({ goalId: second.goalId, revision: second.revision });
    if (manual) expect(app.workspace.runRoutineNow(bot.botId, routine.id, 'run').taskId).toBe(run.taskId);
    expect(app.tasks.get(run.taskId).goalAssignment).toEqual(run.goalAssignment);
  });
}

test('unrelated chat, unassigned old runs and explicit takeover of a paused plan acquire no guessed goal', () => {
  const { bot, routine } = setup();
  const unknown = app.workspace.runRoutineNow(bot.botId, routine.id, 'before-link');
  app.tasks.finish(unknown.taskId, 'succeeded', report);
  const current = linked(bot.botId, routine.id);
  const chat = app.tasks.send(bot.botId, '讨论别的事', 'chat');
  expect(chat.goalContext).toHaveLength(1);
  expect(chat.goalAssignment).toBeUndefined();
  expect(app.workspace.runRoutineNow(bot.botId, routine.id, 'before-link').goalAssignment).toBeUndefined();
  app.goals.act(current.goalId, current.revision, 'pause');
  app.workspace.setRoutine(bot.botId, routine.id, false);
  const independent = app.workspace.runRoutineNow(bot.botId, routine.id, 'takeover');
  expect(independent.goalAssignment).toBeUndefined();
  expect(app.goals.get(current.goalId).status).toBe('paused');
});

test('a completed goal retaining the plan id cannot claim the new goal\'s run', () => {
  const { bot, routine } = setup();
  const first = linked(bot.botId, routine.id, 'first');
  app.goals.act(first.goalId, first.revision, 'complete');
  const second = linked(bot.botId, routine.id, 'second');
  app.workspace.setRoutine(bot.botId, routine.id, false);
  const run = app.workspace.runRoutineNow(bot.botId, routine.id, 'new-period');
  expect(app.goals.get(first.goalId).routineIds).toContain(routine.id);
  expect(run.goalAssignment).toEqual({ goalId: second.goalId, revision: second.revision });
});

test('explicit revisions preserve original attribution while read-only Page questions and material reuse do not', () => {
  const { bot, routine } = setup();
  const first = linked(bot.botId, routine.id, 'first');
  const run = app.workspace.runRoutineNow(bot.botId, routine.id, 'source');
  expect(run.goalAssignment).toBeDefined();
  app.tasks.finish(run.taskId, 'succeeded', report);
  const saved = app.deliverables.setSaved(app.tasks.get(run.taskId), true);
  app.goals.link(first.goalId, first.revision, routine.id, false);
  linked(bot.botId, routine.id, 'second');
  const revision = app.tasks.send(bot.botId, '请继续修改报告', 'legacy-revision', { revisionOf: saved.id });
  const pageEdit = app.tasks.send(bot.botId, '请修改这份报告文档，补充风险', 'page-revision', {
    pageReference: { id: saved.id, version: saved.version },
  });
  expect(pageEdit.pageReference?.action).toBe('revise');
  expect(revision.goalAssignment).toEqual(run.goalAssignment);
  expect(pageEdit.goalAssignment).toEqual(run.goalAssignment);
  const read = app.tasks.send(bot.botId, '请解释这份报告，不要修改', 'read', {
    pageReference: { id: saved.id, version: saved.version },
  });
  expect(read.goalAssignment).toBeUndefined();
  const materials = app.tasks.send(bot.botId, '用这些材料处理别的事', 'materials', { materialsOf: run });
  expect(materials.goalAssignment).toBeUndefined();
  app.tasks.finish(revision.taskId, 'failed', undefined, '合成失败');
  const resent = app.tasks.send(bot.botId, revision.prompt, 'resend', { resendOf: revision.taskId });
  expect(resent.goalAssignment).toEqual(run.goalAssignment);
  const answer = app.tasks.send(bot.botId, revision.prompt, 'answer', { rerunOf: revision });
  expect(answer.goalAssignment).toEqual(run.goalAssignment);
});

test('editing an older unassigned result stays unknown even when its plan now has a goal', () => {
  const { bot, routine } = setup();
  const run = app.workspace.runRoutineNow(bot.botId, routine.id, 'source');
  app.tasks.finish(run.taskId, 'succeeded', report);
  const saved = app.deliverables.setSaved(app.tasks.get(run.taskId), true);
  linked(bot.botId, routine.id);
  const revision = app.tasks.send(bot.botId, '继续修改原报告', 'edit', { revisionOf: saved.id });
  expect(revision.goalAssignment).toBeUndefined();
});

test('reply-only retries inherit audit attribution without appearing as another goal run', () => {
  const { bot, routine } = setup();
  linked(bot.botId, routine.id);
  const run = app.workspace.runRoutineNow(bot.botId, routine.id, 'source');
  app.tasks.finish(run.taskId, 'succeeded', report);
  const saved = app.deliverables.setSaved(app.tasks.get(run.taskId), true);
  const edit = app.tasks.send(bot.botId, '请修改报告文档，补充风险', 'edit', {
    pageReference: { id: saved.id, version: saved.version },
  });
  app.pages.publish(edit.taskId, { instruction: '请修改报告文档，补充风险', title: '风险版', content: report + '\n风险待核' });
  app.tasks.finish(edit.taskId, 'failed', undefined, '合成最终回复失败');
  expect(run.goalAssignment).toBeDefined();
  const retry = app.tasks.retryReply(edit.taskId, 'reply');
  expect(retry.goalAssignment).toEqual(run.goalAssignment);
  const progress = app.goals.progress(run.goalAssignment!.goalId);
  expect(progress.runs.some(item => item.taskId === retry.taskId)).toBe(false);
  expect(progress.runs.find(item => item.taskId === edit.taskId)?.deliverable?.version).toBe(saved.version + 1);
});

test('HTTP progress uses exact frozen goal ids, hides private data and preserves current revision-independent history', async () => {
  const { bot, routine } = setup();
  const first = linked(bot.botId, routine.id, 'first');
  const beforeLink = app.tasks.send(bot.botId, '同助手无关聊天 PASSWORD=synthetic', 'unrelated');
  app.tasks.finish(beforeLink.taskId, 'succeeded', report);
  const run = app.workspace.runRoutineNow(bot.botId, routine.id, 'run');
  app.tasks.finish(run.taskId, 'succeeded', report);
  const saved = app.deliverables.setSaved(app.tasks.get(run.taskId), true);
  const updated = app.goals.link(first.goalId, first.revision, routine.id, false);
  const second = linked(bot.botId, routine.id, 'second');
  const next = app.workspace.runRoutineNow(bot.botId, routine.id, 'next');
  app.tasks.finish(next.taskId, 'failed', undefined, 'Error: /private/synthetic/token-file stack trace');
  const server = await createHttpServer(app);
  try {
    const response = await server.inject({ method: 'GET', url: `/api/goals/${first.goalId}/progress` });
    expect(response.statusCode).toBe(200);
    const progress = response.json<GoalProgress>();
    expect(updated.revision).not.toBe(first.revision);
    expect(progress).toEqual({ goalId: first.goalId, runs: [{
      taskId: run.taskId, goalRevision: first.revision, createdAt: run.createdAt, status: 'succeeded', live: false,
      kind: 'manual', routine: { id: routine.id, name: routine.name },
      deliverable: { id: saved.id, title: saved.title, rootId: saved.rootId, version: saved.version },
    }] });
    const nextResponse = await server.inject({ method: 'GET', url: `/api/goals/${second.goalId}/progress` });
    expect(nextResponse.json<GoalProgress>().runs.map(task => task.taskId)).toEqual([next.taskId]);
    expect(nextResponse.body).not.toContain('token-file');
    expect(nextResponse.body).not.toContain('stack trace');
    expect(response.body).not.toContain('PASSWORD');
    const missing = await server.inject({ method: 'GET', url: '/api/goals/missing/progress' });
    expect(missing.statusCode).toBe(404);
  } finally { await server.close(); }
});

test('a new plan reusing a former goal\'s material freezes its own current goal', () => {
  const { bot, routine } = setup();
  const first = linked(bot.botId, routine.id, 'first');
  const source = app.workspace.runRoutineNow(bot.botId, routine.id, 'source');
  app.tasks.finish(source.taskId, 'succeeded', report);
  const nextPlan = app.workspace.createRoutine(bot.botId, {
    name: '另一件事', prompt: '复用报告格式处理另一件事', intervalMinutes: 60, requestId: 'next-plan',
    source: { taskId: source.taskId, title: '原报告', materials: 'snapshot' },
  });
  const second = linked(bot.botId, nextPlan.id, 'second');
  const next = app.workspace.runRoutineNow(bot.botId, nextPlan.id, 'next');
  expect(source.goalAssignment).toEqual({ goalId: first.goalId, revision: first.revision });
  expect(next.sourceContext?.taskId).toBe(source.taskId);
  expect(next.goalAssignment).toEqual({ goalId: second.goalId, revision: second.revision });
});

test('progress limits after exact attribution and only exposes saved deliverables', () => {
  const { bot, routine } = setup();
  const current = linked(bot.botId, routine.id);
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    const task = app.workspace.runRoutineNow(bot.botId, routine.id, `run-${i}`);
    app.tasks.finish(task.taskId, 'succeeded', report);
    ids.push(task.taskId);
  }
  for (let i = 0; i < 15; i++) app.tasks.send(bot.botId, `无关聊天 ${i}`, `chat-${i}`);
  const progress = app.goals.progress(current.goalId);
  expect(progress.runs.map(run => run.taskId)).toEqual(ids.slice(-10).reverse());
  expect(progress.runs.every(run => !run.deliverable && !run.live)).toBe(true);
  const savedTask = app.tasks.get(ids.at(-1)!);
  app.deliverables.setSaved(savedTask, true);
  expect(app.goals.progress(current.goalId).runs[0].deliverable?.id).toBe(`dlv:${savedTask.taskId}`);
  app.deliverables.setSaved(savedTask, false);
  expect(app.goals.progress(current.goalId).runs[0].deliverable).toBeUndefined();
  app.tasks.patch(savedTask.taskId, { messageRecalledAt: new Date().toISOString() });
  expect(app.goals.progress(current.goalId).runs.some(run => run.taskId === savedTask.taskId)).toBe(false);
  expect(app.goals.get(current.goalId).status).toBe('active');
});

test('progress rejects an archived goal owner instead of returning its task history', () => {
  const { bot } = setup();
  const current = goal(bot.botId);
  app.bots.beginArchive(bot.botId);
  app.bots.finishArchive(bot.botId);
  expect(() => app.goals.progress(current.goalId)).toThrow('请先恢复归档 Bot');
});

test('failed admission rolls back assignment, message and outbox together before a request is retried', () => {
  const { bot, routine } = setup();
  const current = linked(bot.botId, routine.id);
  const execution = {
    routineId: routine.id, routineName: routine.name, revision: routine.revision, scheduledAt: new Date().toISOString(),
  };
  expect(() => app.tasks.send(bot.botId, routine.prompt, 'atomic', {
    origin: 'routine', routineExecution: execution, onAdmitted: () => { throw new Error('合成提交失败'); },
  })).toThrow('合成提交失败');
  expect(app.tasks.list(bot.botId)).toEqual([]);
  expect(app.tasks.chat(bot.botId)).toEqual([]);
  expect(app.store.db.prepare('SELECT count(*) AS count FROM outbox').get()?.count).toBe(0);
  const retried = app.tasks.send(bot.botId, routine.prompt, 'atomic', { origin: 'routine', routineExecution: execution });
  expect(retried.goalAssignment).toEqual({ goalId: current.goalId, revision: current.revision });
});

test('HTTP messages ignore supplied goal ownership and do not claim unrelated work', async () => {
  const { bot, routine } = setup();
  const current = linked(bot.botId, routine.id);
  const server = await createHttpServer(app);
  try {
    const response = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: {
      content: '讨论其他事情', requestId: 'forged-assignment',
      goalAssignment: { goalId: current.goalId, revision: current.revision },
    } });
    expect(response.statusCode).toBe(202);
    expect(response.json<TaskRecord>().goalAssignment).toBeUndefined();
    expect(app.goals.progress(current.goalId).runs).toEqual([]);
  } finally { await server.close(); }
});
