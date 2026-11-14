import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import type { Goal } from '../src/contracts/goals.js';

const apps: Application[] = [];
const dirs: string[] = [];
const PAUSED_GOAL_MESSAGE = '这个计划随目标暂停';

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function setup(paused = true) {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-goal-hold-'));
  dirs.push(dir);
  const app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  apps.push(app);
  app.workspace.close();
  const bot = app.bots.create({ name: '持续跟进助手', purpose: '整理合成周报' }, 'bot').bot;
  const plan = app.workspace.createRoutine(bot.botId, {
    name: '周报计划', prompt: '整理合成变化', intervalMinutes: 60, requestId: 'plan',
  });
  const input = {
    botId: bot.botId, title: '持续跟进变化', doneWhen: '用户说停', deliverable: '一页周报',
    nextStep: '整理第一期', sourceTaskId: 'synthetic-source',
  };
  const goal = app.goals.create(input, 'goal');
  const linked = app.goals.link(goal.goalId, goal.revision, plan.id, true);
  const currentGoal = paused ? app.goals.act(goal.goalId, linked.revision, 'pause') : linked;
  return { app, bot, plan, goal: currentGoal, input };
}

function admissionState(app: Application, botId: string) {
  return {
    tasks: app.tasks.list(botId).map(task => task.taskId),
    messages: app.tasks.chat(botId),
    outbox: app.store.db.prepare('SELECT COUNT(*) AS count FROM outbox').get(),
    requests: app.store.db.prepare('SELECT COUNT(*) AS count FROM requests').get(),
  };
}

test('HTTP refuses a plan still held by its paused goal without admitting any durable work', async () => {
  const { app, bot, plan, goal } = await setup();
  const before = admissionState(app, bot.botId);
  const planBefore = app.store.get<BotRoutine>('bot-routine', plan.id);
  const server = await createHttpServer(app);
  try {
    const response = await server.inject({
      method: 'POST', url: `/api/bots/${bot.botId}/routines/${plan.id}/run`, payload: { requestId: 'held-http' },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain(PAUSED_GOAL_MESSAGE);
    expect(admissionState(app, bot.botId)).toEqual(before);
    expect(app.store.get<BotRoutine>('bot-routine', plan.id)).toEqual(planBefore);
    expect(app.goals.get(goal.goalId)).toEqual(goal);
    expect(app.store.onceResult(`message:routine-now:${plan.id}:held-http`)).toBeUndefined();
  } finally {
    await server.close();
  }
});

test('a refused request can run once after the goal resumes, then replays the same task', async () => {
  const { app, bot, plan, goal } = await setup();
  expect(() => app.workspace.runRoutineNow(bot.botId, plan.id, 'retry-after-resume')).toThrow(PAUSED_GOAL_MESSAGE);
  app.goals.act(goal.goalId, goal.revision, 'resume');
  const admitted = app.workspace.runRoutineNow(bot.botId, plan.id, 'retry-after-resume');
  expect(app.workspace.runRoutineNow(bot.botId, plan.id, 'retry-after-resume').taskId).toBe(admitted.taskId);
  expect(app.tasks.list(bot.botId)).toHaveLength(1);
});

test('pausing a goal preserves a previously admitted request replay but refuses a new request', async () => {
  const { app, bot, plan, goal } = await setup(false);
  const admitted = app.workspace.runRoutineNow(bot.botId, plan.id, 'before-pause');
  app.goals.act(goal.goalId, goal.revision, 'pause');
  expect(app.workspace.runRoutineNow(bot.botId, plan.id, 'before-pause').taskId).toBe(admitted.taskId);
  expect(() => app.workspace.runRoutineNow(bot.botId, plan.id, 'after-pause')).toThrow(PAUSED_GOAL_MESSAGE);
  expect(app.tasks.list(bot.botId)).toHaveLength(1);
  expect(app.tasks.get(admitted.taskId).cancellationPending).toBeUndefined();
});

test.each(['pause', 'resume'] as const)('explicit plan %s still takes control from a paused goal', async action => {
  const { app, bot, plan, goal } = await setup();
  const changed = app.workspace.setRoutine(bot.botId, plan.id, action === 'pause');
  expect(changed.pausedByGoal).toBeUndefined();
  const task = app.workspace.runRoutineNow(bot.botId, plan.id, 'explicit-control');
  expect(task.routineExecution?.manual).toBe(true);
  expect(app.goals.get(goal.goalId).status).toBe('paused');
  expect(app.store.get<BotRoutine>('bot-routine', plan.id)?.paused).toBe(action === 'pause');
});

test.each([
  { name: 'name', patch: { name: '新的周报名称' } },
  { name: 'prompt', patch: { prompt: '整理新的合成内容' } },
  { name: 'schedule', patch: { schedule: { kind: 'interval' as const, intervalMinutes: 90 } } },
])('editing the plan $name retains its goal pause and still refuses manual admission', async ({ patch }) => {
  const { app, bot, plan } = await setup();
  const current = app.store.get<BotRoutine>('bot-routine', plan.id)!;
  app.workspace.updateRoutine(bot.botId, plan.id, patch, current.revision);
  expect(() => app.workspace.runRoutineNow(bot.botId, plan.id, 'edited-held-plan')).toThrow(PAUSED_GOAL_MESSAGE);
  expect(app.tasks.list(bot.botId)).toEqual([]);
});

test('unlinking a paused goal leaves a stale marker that cannot block independent manual work', async () => {
  const { app, bot, plan, goal } = await setup();
  app.goals.link(goal.goalId, goal.revision, plan.id, false);
  expect(app.store.get<BotRoutine>('bot-routine', plan.id)?.pausedByGoal).toBe(goal.goalId);
  expect(app.workspace.runRoutineNow(bot.botId, plan.id, 'unlinked').routineExecution?.manual).toBe(true);
});

test.each(['complete', 'end'] as const)('a historical %s goal marker does not prevent a new goal reusing the plan', async action => {
  const { app, bot, plan, goal, input } = await setup();
  app.goals.act(goal.goalId, goal.revision, action);
  const next = app.goals.create({ ...input, title: '新一期目标' }, 'next-goal');
  app.goals.link(next.goalId, next.revision, plan.id, true);
  expect(app.store.get<BotRoutine>('bot-routine', plan.id)?.pausedByGoal).toBe(goal.goalId);
  expect(app.workspace.runRoutineNow(bot.botId, plan.id, 'new-goal').routineExecution?.manual).toBe(true);
});

test.each(['missing', 'foreign-bot', 'active', 'running-plan'] as const)(
  'a stale %s hold marker cannot deny a manual run', async fixture => {
    const { app, bot, plan, goal, input } = await setup();
    const current = app.store.get<BotRoutine>('bot-routine', plan.id)!;
    if (fixture === 'missing') {
      app.store.put('bot-routine', plan.id, { ...current, pausedByGoal: 'missing-goal' });
    } else if (fixture === 'foreign-bot') {
      const other = app.bots.create({ name: '另一个助手' }, 'other-bot').bot;
      const foreign = app.goals.create({ ...input, botId: other.botId }, 'foreign-goal');
      const pausedForeign = app.goals.act(foreign.goalId, foreign.revision, 'pause');
      app.store.put('goal', foreign.goalId, { ...pausedForeign, routineIds: [plan.id] } satisfies Goal);
      app.store.put('bot-routine', plan.id, { ...current, pausedByGoal: foreign.goalId });
    } else if (fixture === 'active') {
      app.store.put('goal', goal.goalId, { ...goal, status: 'active' } satisfies Goal);
    } else {
      app.store.put('bot-routine', plan.id, { ...current, paused: false });
    }
    expect(app.workspace.runRoutineNow(bot.botId, plan.id, `stale-${fixture}`).routineExecution?.manual).toBe(true);
  },
);
