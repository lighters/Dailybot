import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { GoalProgress } from '../src/contracts/goals.js';
import { QUESTION_KIND } from '../src/contracts/questions.js';

let dir: string;
let app: Application;
let http: FastifyInstance;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-goal-pending-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  http = await createHttpServer(app);
});
afterEach(async () => {
  await http?.close();
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});
function setup() {
  const bot = app.bots.create({ name: '目标提问作者', purpose: '整理合成报告' }, 'bot').bot;
  const plan = app.workspace.createRoutine(bot.botId, {
    name: '每期报告', prompt: '整理这期报告', intervalMinutes: 60, requestId: 'plan',
  });
  const created = app.goals.create({ botId: bot.botId, title: '目标', doneWhen: '用户确认', deliverable: '报告',
    nextStep: '第一期', sourceTaskId: 'synthetic-source' }, 'goal');
  const goal = app.goals.link(created.goalId, created.revision, plan.id, true);
  const source = app.workspace.runRoutineNow(bot.botId, plan.id, 'source');
  app.tasks.finish(source.taskId, 'succeeded', '# 合成报告\n\n' + '这是需要保留来源与版本的合成报告。'.repeat(12));
  const saved = app.deliverables.setSaved(app.tasks.get(source.taskId), true);
  const revision = app.tasks.send(bot.botId, '请修改这份报告文档，恢复来源后发布修订', 'revision', {
    pageReference: { id: saved.id, version: saved.version },
  });
  const asked = app.questions.ask(revision.taskId, {
    title: '来源读取失败，请确认继续',
    questions: [
      { id: 'next', prompt: '来源恢复后如何继续？', kind: 'choice', options: ['恢复后重试', '先停止'] },
      { id: 'scope', prompt: '这次核对哪一期？', kind: 'text' },
    ],
  });
  if (!('questionId' in asked)) throw new Error('Expected a real QuestionService card');
  const card = app.questions.get(asked.questionId);
  return { bot, goal, plan, revision, card };
}
async function read(goalId: string) {
  const response = await http.inject({ method: 'GET', url: `/api/goals/${goalId}/progress` });
  expect(response.statusCode).toBe(200);
  return { progress: response.json<GoalProgress>(), raw: response.body };
}

test('HTTP reports the exact actionable card while preserving the succeeded Task and active Goal', async () => {
  const { goal, revision, card } = setup();
  app.tasks.finish(revision.taskId, 'succeeded', '请在原卡回答，尚未交付修订。');
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.find(run => run.taskId === revision.taskId)).toMatchObject({
    status: 'succeeded', pendingQuestion: {
      questionId: card.questionId, title: '来源读取失败，请确认继续',
      prompts: ['来源恢复后如何继续？', '这次核对哪一期？'],
    },
  });
  expect(raw).not.toContain('恢复后重试');
  expect(raw).not.toContain('先停止');
  expect(app.tasks.get(revision.taskId).status).toBe('succeeded');
  expect(app.goals.get(goal.goalId).status).toBe('active');
  expect(progress.runs.find(run => run.taskId === revision.taskId)?.deliverable).toBeUndefined();
});

for (const status of ['failed', 'running'] as const) {
  test(`an actionable question preserves the actual ${status} execution in the progress response`, async () => {
    const { goal, revision, card } = setup();
    app.tasks.patch(revision.taskId, { status });
    const { progress } = await read(goal.goalId);
    expect(progress.runs.find(run => run.taskId === revision.taskId)).toMatchObject({
      status, pendingQuestion: { questionId: card.questionId },
    });
    expect(app.tasks.get(revision.taskId).status).toBe(status);
  });
}

test('answering removes the pending projection and never returns private answer values', async () => {
  const { goal, revision, card } = setup();
  app.tasks.finish(revision.taskId, 'succeeded', '请回答原卡。');
  app.questions.answer(card.questionId, { expectedRevision: card.revision, requestId: 'answer',
    answers: { next: '恢复后重试', scope: 'PRIVATE-ANSWER-ONLY' } });
  expect(app.questions.get(card.questionId).status).toBe('answered');
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.find(run => run.taskId === revision.taskId)).not.toHaveProperty('pendingQuestion');
  expect(raw).not.toContain('PRIVATE-ANSWER-ONLY');
  expect(raw).not.toContain('来源读取失败，请确认继续');
});

test('dismissing a card removes its projection without changing the original Task result', async () => {
  const { goal, revision, card } = setup();
  app.tasks.finish(revision.taskId, 'succeeded', '请回答原卡。');
  app.questions.dismiss(card.questionId, card.revision);
  expect(app.questions.get(card.questionId).status).toBe('dismissed');
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.find(run => run.taskId === revision.taskId)).not.toHaveProperty('pendingQuestion');
  expect(raw).not.toContain(card.title);
  expect(app.tasks.get(revision.taskId).status).toBe('succeeded');
});

test('cancelling an in-flight asking Task makes its card effectively expired and hides its question', async () => {
  const { goal, revision, card } = setup();
  await app.cancelTask(revision.taskId);
  expect(app.questions.get(card.questionId).status).toBe('expired');
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.find(run => run.taskId === revision.taskId)).toMatchObject({ status: 'cancelled' });
  expect(progress.runs.find(run => run.taskId === revision.taskId)).not.toHaveProperty('pendingQuestion');
  expect(raw).not.toContain(card.title);
});

test('recalling the asking message removes both its attributed run and actionable question', async () => {
  const { bot, goal, revision, card } = setup();
  app.tasks.finish(revision.taskId, 'succeeded', '请回答原卡。');
  const message = app.tasks.chat(bot.botId).find(item => item.taskId === revision.taskId && item.role === 'user');
  await app.recallMessage(bot.botId, message!.id);
  expect(app.questions.get(card.questionId).status).toBe('expired');
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.some(run => run.taskId === revision.taskId)).toBe(false);
  expect(raw).not.toContain(card.title);
});

for (const field of ['questionId', 'taskId', 'botId', 'groupId'] as const) {
  test(`a persisted card with a different ${field} cannot leak into the assigned run`, async () => {
    const { goal, revision, card } = setup();
    app.tasks.finish(revision.taskId, 'succeeded', '请回答原卡。');
    // A corrupt or legacy pointer is a negative storage fixture, never a seeded successful E2E run.
    app.store.put(QUESTION_KIND, card.questionId, { ...card, [field]: 'foreign-owner', title: 'FOREIGN-CARD-PRIVATE' });
    const { progress, raw } = await read(goal.goalId);
    expect(progress.runs.find(run => run.taskId === revision.taskId)).not.toHaveProperty('pendingQuestion');
    expect(raw).not.toContain('FOREIGN-CARD-PRIVATE');
  });
}

test('a Task pointer cannot expose another real card from a different assistant', async () => {
  const { goal, revision } = setup();
  const other = app.bots.create({ name: '另一位作者', purpose: '无关工作' }, 'other-bot').bot;
  const foreign = app.tasks.send(other.botId, '无关问题', 'foreign');
  const asked = app.questions.ask(foreign.taskId, { title: 'FOREIGN-ACTUAL-CARD',
    questions: [{ id: 'x', prompt: '不属于此目标的问题', kind: 'text' }] });
  if (!('questionId' in asked)) throw new Error('Expected the unrelated real card');
  app.tasks.patch(revision.taskId, { questionId: asked.questionId });
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.find(run => run.taskId === revision.taskId)).not.toHaveProperty('pendingQuestion');
  expect(raw).not.toContain('FOREIGN-ACTUAL-CARD');
});

test('a missing legacy card is omitted without failing the progress HTTP response', async () => {
  const { goal, revision } = setup();
  app.tasks.patch(revision.taskId, { questionId: 'question-missing' });
  const { progress } = await read(goal.goalId);
  expect(progress.runs.find(run => run.taskId === revision.taskId)).not.toHaveProperty('pendingQuestion');
});

test('reassigning the plan cannot move an earlier pending card into the new Goal', async () => {
  const { bot, goal, plan, revision, card } = setup();
  app.tasks.finish(revision.taskId, 'succeeded', '请回答原卡。');
  app.goals.link(goal.goalId, goal.revision, plan.id, false);
  const created = app.goals.create({ botId: bot.botId, title: '另一个目标', doneWhen: '用户确认', deliverable: '报告',
    nextStep: '另一期', sourceTaskId: 'synthetic-other' }, 'other-goal');
  const other = app.goals.link(created.goalId, created.revision, plan.id, true);
  const original = await read(goal.goalId);
  expect(original.progress.runs.find(run => run.taskId === revision.taskId)).toMatchObject({
    pendingQuestion: { questionId: card.questionId },
  });
  const next = await read(other.goalId);
  expect(next.progress.runs).toEqual([]);
  expect(next.raw).not.toContain(card.title);
});

test('a legacy pending record cannot revive a cancelled Task question', async () => {
  const { goal, revision, card } = setup();
  await app.cancelTask(revision.taskId);
  app.store.put(QUESTION_KIND, card.questionId, card);
  expect(app.questions.get(card.questionId).status).toBe('expired');
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.find(run => run.taskId === revision.taskId)).not.toHaveProperty('pendingQuestion');
  expect(raw).not.toContain(card.title);
});

test('an unrelated chat question on the same assistant is never guessed into the Goal', async () => {
  const { bot, goal, revision, card } = setup();
  app.questions.dismiss(card.questionId, card.revision);
  app.tasks.finish(revision.taskId, 'succeeded', '已跳过。');
  const unrelated = app.tasks.send(bot.botId, '讨论无关安排', 'unrelated');
  app.questions.ask(unrelated.taskId, { title: 'UNRELATED-PRIVATE',
    questions: [{ id: 'x', prompt: '无关问题', kind: 'text' }] });
  const { progress, raw } = await read(goal.goalId);
  expect(progress.runs.some(run => run.taskId === unrelated.taskId)).toBe(false);
  expect(raw).not.toContain('UNRELATED-PRIVATE');
});

test('an archived Goal assistant cannot expose its questions through the progress HTTP route', async () => {
  const { bot, goal, card } = setup();
  await app.archiveBot(bot.botId);
  const response = await http.inject({ method: 'GET', url: `/api/goals/${goal.goalId}/progress` });
  expect(response.statusCode).toBe(409);
  expect(response.body).not.toContain(card.title);
});
