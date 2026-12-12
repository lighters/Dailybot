import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import type { Goal } from '../src/contracts/goals.js';

let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
let dir: string;
let botId: string;
let goal: Goal;
const createGoal = (id: string, owner = botId) => app.goals.create({
  botId: owner, title: '跟进会议', doneWhen: '验收完成', deliverable: '纪要', nextStep: '确认责任人', sourceTaskId: id,
}, id);
const open = async () => {
  app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 60_000 });
  app.workspace.close();
  server = await createHttpServer(app);
};
const close = async () => {
  await server.close();
  await app.close();
};
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-routine-goal-'));
  await open();
  botId = app.bots.create({ name: '秘书', purpose: '记录会议结论' }, 'assistant').bot.botId;
  goal = createGoal('launch');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await close();
  await rm(dir, { recursive: true, force: true });
});

const target = ({ goalId, revision }: Goal) => ({ goalId, expectedRevision: revision });
const post = (extra: object) => server.inject({
  method: 'POST', url: `/api/bots/${botId}/routines`,
  payload: { name: '每周纪要', prompt: '每周更新会议结论', intervalMinutes: 60, requestId: 'plan', ...extra },
});
const list = () => app.workspace.details(botId).routines;
const events = () => app.store.eventsAfter(0).filter(event => event.type === 'routine.updated' || event.type === 'goal.updated');

test('create plus link has one receipt; a delayed retry after restart and unlink cannot bind the plan again', async () => {
  const selection = { goal: target(goal), saveResults: true };
  const before = events().length;
  const response = await post(selection);
  expect(response.statusCode).toBe(201);
  const plan = response.json<BotRoutine>();
  expect(app.goals.get(goal.goalId)).toMatchObject({ routineIds: [plan.id], revision: 2 });
  expect(events().slice(before).map(event => event.type).sort()).toEqual(['goal.updated', 'routine.updated']);
  expect((await post(selection)).json()).toEqual(plan);
  expect((await post({ saveResults: true })).statusCode).toBe(409);
  expect((await post({ ...selection, goal: target(createGoal('other')) })).statusCode).toBe(409);
  expect((await post({ ...selection, goal: target(app.goals.get(goal.goalId)) })).statusCode).toBe(409);
  const task = app.workspace.runRoutineNow(botId, plan.id, 'first');
  expect(task.goalAssignment).toEqual({ goalId: goal.goalId, revision: 2 });
  app.tasks.finish(task.taskId, 'succeeded', '周二验收。');
  await close();
  await open();
  const current = app.goals.get(goal.goalId);
  expect(current.routineIds).toEqual([plan.id]);
  app.goals.link(goal.goalId, current.revision, plan.id, false);
  const count = events().length;
  expect((await post(selection)).json()).toEqual(plan);
  expect(list()).toHaveLength(1);
  expect(events()).toHaveLength(count);
  expect(app.goals.get(goal.goalId).routineIds).toEqual([]);
  expect(app.goals.progress(goal.goalId).runs[0].deliverable?.id).toBe(app.deliverables.forTask(task.taskId)?.id);
  expect(app.workspace.runRoutineNow(botId, plan.id, 'second').goalAssignment).toBeUndefined();
});

test('only the exact active goal of this assistant is eligible, and rejection leaves no stand-alone plan', async () => {
  const other = app.bots.create({ name: '产品', purpose: '产品反馈' }, 'other').bot;
  const foreign = createGoal('foreign', other.botId);
  const paused = app.goals.act(goal.goalId, goal.revision, 'pause');
  const ended = app.goals.act(paused.goalId, paused.revision, 'end');
  const fresh = createGoal('fresh');
  const hold = app.goals.act(fresh.goalId, fresh.revision, 'pause');
  const resumed = app.goals.act(hold.goalId, hold.revision, 'resume');
  const count = events().length;
  for (const [choice, status] of [
    [target(foreign), 404], [{ goalId: 'missing', expectedRevision: 1 }, 404],
    [target(goal), 409], [target(ended), 409], [target(fresh), 409],
    [{ goalId: goal.goalId }, 400], [{ goalId: '', expectedRevision: 3 }, 400], [null, 400],
  ] as const) expect((await post({ goal: choice })).statusCode).toBe(status);
  expect(list()).toEqual([]);
  expect(events()).toHaveLength(count);
  const currentHold = app.goals.act(resumed.goalId, resumed.revision, 'pause');
  expect((await post({ goal: target(currentHold) })).statusCode).toBe(409);
  expect(list()).toEqual([]);
  const active = app.goals.act(resumed.goalId, currentHold.revision, 'resume');
  expect((await post({ goal: target(active) })).statusCode).toBe(201);
  expect(list()).toHaveLength(1);
});

test('a failed second write rolls back the plan, both events and the request key', async () => {
  const put = app.store.put.bind(app.store);
  const before = events().length;
  const fault = vi.spyOn(app.store, 'put').mockImplementation((kind, id, value) => {
    put(kind, id, value);
    if (kind === 'goal') throw new Error('simulated interrupted link');
  });
  const payload = { goal: target(goal) };
  expect((await post(payload)).statusCode).toBe(500);
  fault.mockRestore();
  expect(list()).toEqual([]);
  expect(app.goals.get(goal.goalId)).toEqual(goal);
  expect(events()).toHaveLength(before);
  expect((await post(payload)).statusCode).toBe(201);
  expect(app.goals.get(goal.goalId).routineIds).toEqual([list()[0].id]);
});

test('an unselected goal is never inferred from the source or the assistant', async () => {
  const plan = (await post({ goal: target(goal), saveResults: true })).json<BotRoutine>();
  const task = app.workspace.runRoutineNow(botId, plan.id, 'first');
  app.tasks.finish(task.taskId, 'succeeded', '下周二验收。');
  const source = { taskId: task.taskId, materials: 'latest', title: '项目验收' };
  const second = await post({ source, requestId: 'second' });
  expect(second.statusCode).toBe(201);
  const other = app.workspace.runRoutineNow(botId, second.json().id, 'second-run');
  expect(other.sourceContext?.taskId).toBe(task.taskId);
  expect(other.goalAssignment).toBeUndefined();
  expect(app.goals.get(goal.goalId).routineIds).toEqual([plan.id]);
});
