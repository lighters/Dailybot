import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

function worker(mode: string, dir: string, stage: string, taskId = '') {
  return fork(fileURLToPath(new URL('../scripts/scheduled-recovery-worker.ts', import.meta.url)), [mode, dir, stage, taskId], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}
async function message(child: ChildProcess, event: string): Promise<any> {
  return new Promise((resolve, reject) => {
    let stderr = '', received = false;
    child.stderr?.on('data', data => { stderr += data; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Scheduled recovery timeout waiting for ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', (m: any) => { if (m.event === event) { received = true; clearTimeout(timer); resolve(m); } });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('exit', (code, signal) => { clearTimeout(timer); if (!received) reject(new Error(`Worker exited ${code ?? signal} before ${event}: ${stderr}`)); });
  });
}
async function stopped(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => child.once('exit', () => resolve()));
}
for (const stage of ['afterRoutineAdmission', 'beforeProjection']) {
  test(`overdue scheduled occurrence survives SIGKILL at ${stage} and projects exactly one stored reply`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dailybot-scheduled-recovery-')); const children: ChildProcess[] = [];
    try {
      const seed = worker('seed', dir, stage); children.push(seed); const boundary = await message(seed, 'boundary');
      seed.kill('SIGKILL'); await stopped(seed); expect(seed.signalCode).toBe('SIGKILL');
      // Read the committed admission and cursor after the real process death, before recovery.
      const product = new ProductStore(join(dir, 'product.sqlite'));
      try {
        const tasks = product.list<TaskRecord>('task'); expect(tasks).toHaveLength(1); expect(tasks[0].taskId).toBe(boundary.taskId);
        const routine = product.get<BotRoutine>('bot-routine', boundary.routineId)!;
        expect(routine.lastTaskId).toBe(boundary.taskId); expect(routine.revision).toBe(4);
        expect(Date.parse(routine.nextRunAt!)).toBeGreaterThan(Date.now());
        if (stage === 'afterRoutineAdmission') expect(product.calls()).toBe(0);
        else expect(product.calls()).toBe(2);
      } finally { product.close(); }
      const recover = worker('recover', dir, stage, boundary.taskId); children.push(recover);
      const result = await message(recover, 'recovered'); await stopped(recover);
      expect(result.task.taskId).toBe(boundary.taskId); expect(result.task.status).toBe('succeeded'); expect(result.task.origin).toBe('routine');
      expect(result.task.routineExecution).toEqual({ routineId: boundary.routineId, routineName: boundary.routineName, scheduledAt: boundary.scheduledAt, revision: 4 });
      expect(result.task.routineResult).toBeUndefined(); expect(result.tasks).toHaveLength(1);
      expect(result.task.recoveredAt).toBeTruthy();
      expect(result.routines).toHaveLength(1); expect(result.routines[0].id).toBe(boundary.routineId); expect(result.routines[0].revision).toBe(4);
      expect(result.routines[0].lastTaskId).toBe(boundary.taskId); expect(result.userMessages).toBe(1); expect(result.replies).toBe(1); expect(result.mappings).toBe(1);
      expect(result.metrics.modelRequests).toBe(2); expect(result.metrics.liveRequests).toBe(0);
      const again = worker('recover', dir, stage, boundary.taskId); children.push(again);
      const repeated = await message(again, 'recovered'); await stopped(again);
      expect(repeated.task.conversationId).toBe(result.task.conversationId); expect(repeated.task.taskId).toBe(boundary.taskId);
      expect(repeated.tasks).toHaveLength(1); expect(repeated.replies).toBe(1); expect(repeated.userMessages).toBe(1);
      expect(repeated.metrics.modelRequests).toBe(result.metrics.modelRequests); expect(repeated.routines).toEqual(result.routines);
      // These are local durable synthetic ledger/projection checks; no remote exactly-once claim.
    } finally {
      for (const child of children) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await stopped(child); }
      await rm(dir, { recursive: true, force: true });
    }
  });
}
test('cursor failure rolls back task, message, outbox and occurrence request together', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-scheduled-atomic-')), store = new ProductStore(join(dir, 'product.sqlite'));
  try {
    const bots = new BotService(store), bot = bots.list()[0], tasks = new TaskService(store, bots, undefined, 1);
    const routine = { id: 'atomic', botId: bot.botId, name: 'Atomic', prompt: 'Prepare', revision: 1, paused: false,
      schedule: { kind: 'interval', intervalMinutes: 5 }, nextRunAt: '2026-01-01T00:00:00.000Z' };
    store.put('bot-routine', routine.id, routine); const chatBefore = tasks.chat(bot.botId);
    const execution = { routineId: routine.id, routineName: routine.name, scheduledAt: routine.nextRunAt, revision: routine.revision };
    const occurrence = { origin: 'routine' as const, routineExecution: execution };
    expect(() => tasks.send(bot.botId, routine.prompt, 'atomic-occurrence', { ...occurrence, onAdmitted: task => {
      store.put('bot-routine', routine.id, { ...routine, lastTaskId: task.taskId, nextRunAt: '2030-01-01T00:00:00.000Z' });
      throw new Error('cursor write interrupted');
    } })).toThrow('cursor write interrupted');
    expect(tasks.list()).toHaveLength(0); expect(tasks.chat(bot.botId)).toEqual(chatBefore); expect(store.get('bot-routine', routine.id)).toEqual(routine);
    expect((store.db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n).toBe(0);
    let writes = 0;
    const admitted = tasks.send(bot.botId, routine.prompt, 'atomic-occurrence', { ...occurrence, onAdmitted: task => {
      writes++; store.put('bot-routine', routine.id, { ...routine, lastTaskId: task.taskId, nextRunAt: '2030-01-01T00:00:00.000Z' });
    } });
    expect(tasks.list()).toHaveLength(1); expect(store.get<BotRoutine>('bot-routine', routine.id)?.lastTaskId).toBe(admitted.taskId);
    const repeat = tasks.send(bot.botId, routine.prompt, 'atomic-occurrence', { ...occurrence, onAdmitted: () => { writes++; } });
    expect(repeat.taskId).toBe(admitted.taskId);
    expect(writes).toBe(1);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});
test('legacy admitted task with an unadvanced due cursor is repaired using its original identity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-scheduled-legacy-')); const children: ChildProcess[] = [];
  try {
    const store = new ProductStore(join(dir, 'product.sqlite')); let id: string, scheduledAt: string;
    try {
      const bots = new BotService(store), bot = bots.list()[0], tasks = new TaskService(store, bots, undefined, 1);
      scheduledAt = new Date(Date.now() - 3 * 86400_000).toISOString();
      store.put('bot-routine', 'legacy', { id: 'legacy', botId: bot.botId, name: 'Legacy', prompt: 'Prepare meeting', revision: 4, paused: false,
        schedule: { kind: 'interval', intervalMinutes: 5 }, nextRunAt: scheduledAt });
      // Reproduce the old persisted admission-before-cursor state without exposing a
      // non-atomic boundary in the new implementation.
      id = tasks.send(bot.botId, 'Prepare meeting', `routine:legacy:v4:${scheduledAt}`, { origin: 'routine' }).taskId;
    } finally { store.close(); }
    const child = worker('recover', dir, 'legacy', id!); children.push(child); const result = await message(child, 'recovered'); await stopped(child);
    expect(result.task.taskId).toBe(id!); expect(result.task.status).toBe('succeeded'); expect(result.tasks).toHaveLength(1); expect(result.replies).toBe(1);
    expect(result.task.routineExecution).toEqual({ routineId: 'legacy', routineName: 'Legacy', scheduledAt: scheduledAt!, revision: 4 });
    expect(result.routines[0].lastTaskId).toBe(id!); expect(Date.parse(result.routines[0].nextRunAt)).toBeGreaterThan(Date.now());
    const again = worker('recover', dir, 'legacy', id!); children.push(again); const repeated = await message(again, 'recovered'); await stopped(again);
    expect(repeated.tasks).toHaveLength(1); expect(repeated.metrics.modelRequests).toBe(result.metrics.modelRequests); expect(repeated.replies).toBe(1);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await stopped(child); }
    await rm(dir, { recursive: true, force: true });
  }
});
