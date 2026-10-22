import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

type Boundary = { event: 'boundary'; stage: 'afterCancelIntent'; parentTaskId: string; childTaskId: string };
type Evidence = {
  event: 'recovered'; parentTaskId: string; childTaskId: string; tasks: TaskRecord[];
  calls: { id: string; run_id: string; status: string; provider: string }[];
  outbox: { run_id: string; task_id: string; state: string }[];
  messages: { taskId: string; role: string; content: string }[];
  metrics: { modelRequests: number; liveRequests: number; provider: string; maxConcurrentRequests: number }; mappings: number;
};
function worker(mode: 'seed' | 'recover', dir: string, parentTaskId = '') {
  return fork(fileURLToPath(new URL('../scripts/handoff-cancel-worker.ts', import.meta.url)), [mode, dir, parentTaskId], {
    execPath: process.execPath, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}
function message<T extends Boundary | Evidence>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const capture = (data: Buffer) => { stderr = (stderr + data).slice(-16000); };
    const cleanup = () => { clearTimeout(timer); child.removeListener('message', received); child.removeListener('error', failed); child.removeListener('exit', exited); child.stderr?.removeListener('data', capture); };
    const received = (value: unknown) => { if (value && typeof value === 'object' && 'event' in value && value.event === event) { cleanup(); resolve(value as T); } };
    const failed = (error: Error) => { cleanup(); reject(error); };
    const exited = (code: number | null, signal: NodeJS.Signals | null) => failed(new Error(`Cancellation worker exited ${code ?? signal} before ${event}: ${stderr}`));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      failed(new Error(`Cancellation recovery timed out waiting for ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.stderr?.on('data', capture); child.on('message', received); child.once('error', failed); child.once('exit', exited);
  });
}
async function stopped(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const finished = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { child.removeListener('exit', finished); child.kill('SIGKILL'); reject(new Error('Cancellation worker failed to exit within five seconds')); }, 5000);
    child.once('exit', finished);
  });
}

test('SIGKILL after atomic family cancellation settles both original tasks without resuming the child', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-handoff-cancel-')); const workers: ChildProcess[] = [];
  try {
    const seed = worker('seed', dir); workers.push(seed);
    const boundary = await message<Boundary>(seed, 'boundary');
    expect(boundary.stage).toBe('afterCancelIntent');
    seed.kill('SIGKILL'); await stopped(seed); expect(seed.signalCode).toBe('SIGKILL');

    // Independent read after actual process death: both cancellation intents must be durable before any runtime abort.
    const product = new ProductStore(join(dir, 'product.sqlite'));
    let calls: Evidence['calls'], messages: Evidence['messages'];
    try {
      const persisted = product.list<TaskRecord>('task'); expect(persisted).toHaveLength(2);
      const parent = persisted.find(task => task.taskId === boundary.parentTaskId)!, child = persisted.find(task => task.taskId === boundary.childTaskId)!;
      expect(parent).toMatchObject({
        status: 'cancelled', cancellationPending: true, delegations: [{ childTaskId: child.taskId, botId: child.botId }],
      });
      expect(child).toMatchObject({ status: 'cancelled', cancellationPending: true, parentTaskId: parent.taskId, origin: 'delegation', history: [] });
      expect(product.db.prepare('SELECT run_id,task_id,state FROM outbox ORDER BY rowid').all()).toEqual([
        { run_id: parent.runId, task_id: parent.taskId, state: 'cancel_pending' }, { run_id: child.runId, task_id: child.taskId, state: 'cancel_pending' },
      ]);
      calls = product.db.prepare('SELECT id,run_id,status,provider FROM calls ORDER BY rowid').all() as Evidence['calls'];
      expect(calls).toEqual([{ id: expect.any(String), run_id: parent.runId, status: 'done', provider: 'faux' }]);
      messages = persisted.flatMap(task => product.chat(task.botId).filter(entry => entry.taskId === task.taskId)
        .map(({ taskId, role, content }) => ({ taskId: taskId!, role, content })));
      expect(messages).toEqual([
        { taskId: parent.taskId, role: 'user', content: '让「恢复验证助手」负责：整理会议待办' },
        { taskId: child.taskId, role: 'user', content: '整理会议待办' },
      ]);
    } finally { product.close(); }

    const recover = worker('recover', dir, boundary.parentTaskId); workers.push(recover);
    const evidence = await message<Evidence>(recover, 'recovered'); await stopped(recover); expect(recover.exitCode).toBe(0);
    expect(evidence.parentTaskId).toBe(boundary.parentTaskId); expect(evidence.childTaskId).toBe(boundary.childTaskId);
    expect(evidence.tasks).toHaveLength(2);
    for (const task of evidence.tasks) {
      expect(task).toMatchObject({ status: 'cancelled', cancellationPending: false });
      expect(task.response).toBeUndefined(); expect(task.recoveredAt).toBeUndefined();
    }
    expect(evidence.outbox.every(entry => entry.state === 'settled')).toBe(true);
    expect(evidence.calls).toEqual(calls!); expect(evidence.messages).toEqual(messages!);
    expect(evidence.metrics).toMatchObject({ modelRequests: 1, liveRequests: 0, provider: 'faux', maxConcurrentRequests: 0 });
    expect(evidence.mappings).toBe(1);

    const again = worker('recover', dir, boundary.parentTaskId); workers.push(again);
    const repeated = await message<Evidence>(again, 'recovered'); await stopped(again); expect(again.exitCode).toBe(0);
    expect(repeated).toEqual(evidence);
  } finally {
    for (const child of workers) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await stopped(child); }
    await rm(dir, { recursive: true, force: true });
  }
});
