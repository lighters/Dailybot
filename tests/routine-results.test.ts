import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { deliverableId } from '../src/contracts/deliverable.js';

let dir: string;
let app: Application;
let botId: string;
const open = async () => {
  app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 60_000 });
  app.workspace.close();
};
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-routine-results-'));
  await open();
  botId = app.bots.create({ name: '项目秘书', purpose: '整理每周决定' }, 'secretary').bot.botId;
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

const input = { name: '上线跟进', prompt: '整理本周负责人和下一步', intervalMinutes: 60, requestId: 'weekly' };
const plan = () => app.workspace.createRoutine(botId, { ...input, saveResults: true });
const run = (routine: BotRoutine, id: string) => app.workspace.runRoutineNow(botId, routine.id, id);
const saved = (task: TaskRecord) => app.deliverables.forTask(task.taskId);
const finish = (task: TaskRecord, text = '周五上线，林宁跟进。') => app.tasks.finish(task.taskId, 'succeeded', text);

test('a plan only saves with explicit consent and each new period has its own original, even for short replies', () => {
  const initial = app.workspace.createRoutine(botId, input);
  const old = run(initial, 'old');
  const enabled = app.workspace.updateRoutine(botId, initial.id, { saveResults: true }, initial.revision);
  finish(old, '# 仍是候选');
  expect(saved(old)).toBeDefined();
  expect(saved(old)?.excluded).toBeUndefined();
  const created = app.goals.create({
    botId, title: '上线', doneWhen: '确认验收', deliverable: '进展', nextStep: '跟进', sourceTaskId: old.taskId,
  }, 'goal');
  const goal = app.goals.link(created.goalId, created.revision, initial.id, true);
  const manual = run(enabled, 'manual');
  expect(manual.routineExecution).toMatchObject({ manual: true, saveResults: true });
  finish(manual);
  app.workspace.tick(Date.parse(enabled.nextRunAt!));
  const due = app.tasks.list(botId).find(item => item.origin === 'routine' && !item.routineExecution?.manual)!;
  expect(due.routineExecution?.saveResults).toBe(true);
  const off = app.workspace.updateRoutine(botId, enabled.id, { saveResults: false }, enabled.revision);
  finish(due, '改至下周二。');
  for (const task of [manual, due]) {
    expect(saved(task)).toMatchObject({
      botId, taskId: task.taskId, rootId: deliverableId(task.taskId), version: 1, excluded: false, savedByRoutine: true,
    });
    expect(app.pages.readBody(deliverableId(task.taskId)).content).toBe(app.tasks.get(task.taskId).response);
  }
  const after = run(off, 'after');
  finish(after);
  expect(saved(after)).toBeUndefined();
  const ids = app.goals.progress(goal.goalId).runs.flatMap(item => item.deliverable?.id ?? []).sort();
  expect(ids).toEqual([deliverableId(manual.taskId), deliverableId(due.taskId)].sort());
});

test('a full edit that changes only delivery options preserves the actual due time, even when overdue', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
  const original = plan();
  const patch = { prompt: input.prompt, name: input.name, schedule: original.schedule, saveResults: false };
  vi.setSystemTime(new Date('2026-12-01T03:59:59Z'));
  const off = app.workspace.updateRoutine(botId, original.id, patch, original.revision);
  expect(off.nextRunAt).toBe('2026-12-01T04:00:00.000Z');
  vi.setSystemTime(new Date('2026-12-01T04:45:00Z'));
  const on = app.workspace.updateRoutine(botId, off.id, { ...patch, saveResults: true }, off.revision);
  expect(on.nextRunAt).toBe(original.nextRunAt);
  const shifted = app.workspace.updateRoutine(botId, on.id, {
    schedule: { kind: 'interval', intervalMinutes: 30 },
  }, on.revision);
  expect(shifted.nextRunAt).toBe('2026-12-01T05:15:00.000Z');
});

test('an equivalent calendar edit never skips an admission waiting for the host', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  const schedule = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1, 2, 3], times: ['09:00', '12:00'] };
  const original = app.workspace.createRoutine(botId, { ...input, intervalMinutes: undefined, schedule });
  vi.setSystemTime(new Date('2026-12-01T02:00:00Z'));
  const edited = app.workspace.updateRoutine(botId, original.id, {
    schedule: { ...schedule, times: ['12:00', '09:00'], weekdays: [3, 2, 1, 1] }, saveResults: true,
  }, original.revision);
  expect(edited.nextRunAt).toBe('2026-12-01T01:00:00.000Z');
  app.workspace.tick(Date.now());
  expect(app.tasks.list(botId).filter(task => task.routineExecution?.saveResults)).toHaveLength(1);
});

test('replay and startup never undo a manual removal, manual re-save is credited to the user', async () => {
  const routine = plan();
  const task = run(routine, 'now');
  finish(task);
  expect(run(routine, 'now').taskId).toBe(task.taskId);
  finish(task, '重复调用');
  expect(saved(task)?.savedByRoutine).toBe(true);
  app.deliverables.setSaved(app.tasks.get(task.taskId), false);
  await app.close();
  await open();
  expect(saved(task)?.excluded).toBe(true);
  expect(app.deliverables.forBot(botId)).toHaveLength(1);
  expect(() => app.pages.readBody(deliverableId(task.taskId))).toThrow();
  const manual = app.deliverables.setSaved(app.tasks.get(task.taskId), true);
  expect(manual.excluded).toBe(false);
  expect(manual.savedByRoutine).toBeUndefined();
  expect(app.pages.readBody(manual.id).content).toBe('周五上线，林宁跟进。');
});

test('incomplete, blocked, failed and unchanged runs never become automatic deliveries', () => {
  const routine = app.workspace.createRoutine(botId, { ...input, saveResults: true, notifyOnlyOnChange: true });
  const truncated = run(routine, 'truncated');
  app.tasks.patch(truncated.taskId, { responseTruncated: true });
  finish(truncated, '# 截断');
  expect(saved(truncated)?.excluded).toBeUndefined();
  const question = run(routine, 'question');
  app.tasks.patch(question.taskId, { questionId: 'need-answer' });
  finish(question, '# 等待回答');
  const proposal = run(routine, 'proposal');
  app.tasks.patch(proposal.taskId, { proposalIds: ['confirmation'] });
  finish(proposal, '请确认后继续。');
  const quiet = run(routine, 'quiet');
  finish(quiet, '【无变化】\n上周结论仍然有效');
  const empty = run(routine, 'empty');
  finish(empty, '  ');
  for (const status of ['failed', 'cancelled'] as const) {
    app.tasks.finish(run(routine, status).taskId, status, '# 未完成');
  }
  expect(app.deliverables.forBot(botId).filter(item => item.excluded === false)).toEqual([]);
  const changed = run(routine, 'changed');
  finish(changed, '【无变化】是上周的状态，本周已改期。');
  expect(saved(changed)?.excluded).toBe(false);
});

test('HTTP create and edit retain user intent, reject mismatched replays and protect older plan revisions', async () => {
  const server = await createHttpServer(app);
  try {
    const url = `/api/bots/${botId}/routines`;
    const create = (saveResults: boolean) => server.inject({ method: 'POST', url, payload: { ...input, saveResults } });
    const reply = await create(true);
    expect(reply.statusCode).toBe(201);
    const routine = reply.json<BotRoutine>();
    expect(routine.saveResults).toBe(true);
    expect((await create(true)).json().id).toBe(routine.id);
    expect((await create(false)).statusCode).toBe(409);
    const edit = (expectedRevision: number, patch: object) => server.inject({
      method: 'PATCH', url: `${url}/${routine.id}`, payload: { expectedRevision, patch },
    });
    const renamed = (await edit(routine.revision, { name: '每周决定' })).json<BotRoutine>();
    expect(renamed.saveResults).toBe(true);
    expect((await edit(routine.revision, { saveResults: false })).statusCode).toBe(409);
    expect((await edit(renamed.revision, { saveResults: false })).statusCode).toBe(200);
    const details = (await server.inject(`/api/bots/${botId}/details`)).json();
    expect(details.routines).toHaveLength(1);
    expect(details.routines[0].saveResults).toBeFalsy();
  } finally {
    await server.close();
  }
});
