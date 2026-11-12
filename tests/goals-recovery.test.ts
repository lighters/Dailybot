import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import type { BotRoutine } from '../src/bots/workspace.js';
import type { Goal, GoalProgress } from '../src/contracts/goals.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { ProductEvent } from '../src/contracts/events.js';
import { ProductStore } from '../src/storage/product-store.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

type Point = 'link' | 'pause' | 'resume';
type Boundary = { event: 'boundary'; goalId: string; routineId: string; botId: string };
type Evidence = {
  event: 'recovered'; before: Goal; planBefore: BotRoutine; goal: Goal; plan: BotRoutine;
  replayGoalId: string; replayRoutineId: string; goalCount: number; planCount: number;
  retryStatus: number; manualRunStatus?: number; events: ProductEvent[]; tasks: number; outbox: { count: number };
};
const children: ChildProcess[] = [];
const dirs: string[] = [];

async function stopped(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => child.once('exit', () => resolve()));
}

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await stopped(child);
  }
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function worker(mode: 'seed' | 'recover', dir: string, point: Point) {
  const child = fork(fileURLToPath(new URL('../scripts/goals-recovery-worker.ts', import.meta.url)), [mode, dir, point], {
    execPath: process.execPath, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  children.push(child);
  return child;
}

function message<T extends { event: string }>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Goal worker timed out before ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.stderr?.on('data', data => { stderr = (stderr + data).slice(-8000); });
    child.on('message', value => {
      if (value && typeof value === 'object' && 'event' in value && value.event === event) {
        clearTimeout(timer);
        resolve(value as T);
      }
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Goal worker exited ${code} before ${event}: ${stderr}`));
    });
  });
}

test.each(['link', 'pause', 'resume'] as const)(
  'SIGKILL after the goal %s commit preserves the plan relation and replay creates no duplicate', async point => {
    const dir = await mkdtemp(join(tmpdir(), 'dailybot-goal-drill-'));
    dirs.push(dir);
    const seed = worker('seed', dir, point);
    const boundary = await message<Boundary>(seed, 'boundary');
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');

    const product = new ProductStore(join(dir, 'product.sqlite'));
    let committedGoal: Goal | undefined;
    let committedPlan: BotRoutine | undefined;
    try {
      committedGoal = product.get<Goal>('goal', boundary.goalId);
      committedPlan = product.get<BotRoutine>('bot-routine', boundary.routineId);
      const resumed = point === 'resume';
      expect(committedGoal).toMatchObject({
        botId: boundary.botId, status: resumed ? 'active' : 'paused', revision: resumed ? 4 : 3,
        routineIds: [boundary.routineId], pausedRoutineIds: resumed ? [] : [boundary.routineId],
      });
      expect(committedPlan).toMatchObject({ botId: boundary.botId, paused: !resumed, revision: resumed ? 3 : 2 });
      expect(committedPlan?.pausedByGoal).toBe(resumed ? undefined : boundary.goalId);
      const events = product.eventsAfter(0).filter(event => event.type === 'goal.updated');
      expect(events.map(event => event.data.revision)).toEqual(resumed ? [1, 2, 3, 4] : [1, 2, 3]);
    } finally {
      product.db.close();
    }

    const recover = worker('recover', dir, point);
    const evidence = await message<Evidence>(recover, 'recovered');
    await stopped(recover);
    expect(recover.exitCode).toBe(0);
    expect(evidence.before).toEqual(committedGoal);
    expect(evidence.planBefore).toEqual(committedPlan);
    expect(evidence.goal).toEqual(committedGoal);
    expect(evidence.plan).toEqual(committedPlan);
    expect(evidence).toMatchObject({
      replayGoalId: boundary.goalId, replayRoutineId: boundary.routineId, goalCount: 1, planCount: 1,
      retryStatus: 409, events: [], tasks: 0, outbox: { count: 0 },
    });
    expect(evidence.manualRunStatus).toBe(point === 'resume' ? undefined : 409);
  },
);

type AssignmentBoundary = Boundary & { taskId: string };
type AssignmentRecovery = {
  event: 'recovered'; original: TaskRecord;
  next: TaskRecord;
  replayTaskId: string; tasks: string[]; firstProgress: GoalProgress;
  secondProgress: GoalProgress;
  secondGoal: { goalId: string; revision: number }; liveRequests: number;
  messages: { users: number; replies: number }[];
};
function assignmentWorker(mode: 'seed' | 'recover', dir: string, kind: string, taskId = '') {
  const child = fork(fileURLToPath(new URL('../scripts/goal-assignment-recovery-worker.ts', import.meta.url)),
    [mode, dir, kind, taskId], {
      execPath: process.execPath, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
  children.push(child);
  return child;
}
for (const kind of ['scheduled', 'manual', 'projection']) {
  test(`SIGKILL at ${kind} preserves frozen goal ownership after the plan is reassigned`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dailybot-goal-assignment-drill-'));
    dirs.push(dir);
    const seed = assignmentWorker('seed', dir, kind);
    const boundary = await message<AssignmentBoundary>(seed, 'boundary');
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');
    const product = new ProductStore(join(dir, 'product.sqlite'));
    try {
      const task = product.get<TaskRecord>('task', boundary.taskId)!;
      expect(task.goalAssignment).toEqual({ goalId: boundary.goalId, revision: 2 });
      expect(product.get<BotRoutine>('bot-routine', boundary.routineId)?.lastTaskId).toBe(task.taskId);
      expect(product.chat(boundary.botId).filter(item => item.taskId === task.taskId && item.role === 'user')).toHaveLength(1);
      const outbox = product.db.prepare('SELECT count(*) AS count FROM outbox WHERE task_id=?').get(task.taskId);
      expect(outbox?.count).toBe(1);
    } finally { product.close(); }
    const recover = assignmentWorker('recover', dir, kind, boundary.taskId);
    const evidence = await message<AssignmentRecovery>(recover, 'recovered');
    await stopped(recover);
    expect(recover.exitCode).toBe(0);
    expect(evidence.original.goalAssignment).toEqual({ goalId: boundary.goalId, revision: 2 });
    expect(evidence.next.goalAssignment).toEqual(evidence.secondGoal);
    expect(evidence.replayTaskId).toBe(boundary.taskId);
    expect(evidence.tasks).toEqual([boundary.taskId, evidence.next.taskId]);
    expect(evidence.firstProgress.runs.map(task => task.taskId)).toEqual([boundary.taskId]);
    expect(evidence.secondProgress.runs.map(task => task.taskId)).toEqual([evidence.next.taskId]);
    expect(evidence.messages).toEqual([{ users: 1, replies: 1 }, { users: 1, replies: 1 }]);
    expect(evidence.liveRequests).toBe(0);
  });
}
