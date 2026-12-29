import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { openApplication } from '../src/app/bootstrap.js';
import type { ChatMessage, TaskRecord } from '../src/contracts/domain.js';
import { ProductStore } from '../src/storage/product-store.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

type Boundary = { event: 'boundary'; taskId: string };
type Evidence = { event: 'recovered'; task: TaskRecord; messages: ChatMessage[]; metrics: { modelRequests: number } };

function worker(mode: 'seed' | 'recover' | 'steer', dir: string, taskId = '') {
  return fork(fileURLToPath(new URL('../scripts/recall-cancel-worker.ts', import.meta.url)), [mode, dir, taskId], {
    execPath: process.execPath, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}

function message<T extends Boundary | Evidence>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Recall drill timed out waiting for ${event}: ${stderr}`));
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
      reject(new Error(`Recall worker exited ${code} before ${event}: ${stderr}`));
    });
  });
}

async function stopped(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => child.once('exit', () => resolve()));
}

test('SIGKILL between a committed correction and abort resumes one successor with the remaining budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-correction-drill-'));
  const seed = worker('steer', dir);
  try {
    const { taskId } = await message<Boundary>(seed, 'boundary');
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');
    const product = new ProductStore(join(dir, 'product.sqlite'));
    let next: TaskRecord;
    try {
      const original = product.get<TaskRecord>('task', taskId)!;
      expect(original).toMatchObject({ status: 'cancelled', cancellationPending: true });
      expect(product.calls(taskId)).toBe(1);
      next = product.get<TaskRecord>('task', original.supersededBy!)!;
      expect(next).toMatchObject({
        status: 'queued', waitingForStop: true, steerFrom: taskId, maxRequests: original.maxRequests - 1,
      });
      expect(product.calls(next.runId)).toBe(0);
    } finally {
      product.close();
    }
    const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
    try {
      const retry = app.tasks.steer(next.botId, taskId, 1, '只保留周四', 'correction');
      expect(retry.taskId).toBe(next.taskId);
      expect((await app.waitForTask(next.taskId)).status).toBe('succeeded');
      expect(app.tasks.get(taskId)).toMatchObject({ status: 'cancelled', cancellationPending: false });
      expect(app.store.calls(taskId)).toBe(1);
      const replies = app.tasks.chat(next.botId).filter(entry => entry.role === 'assistant');
      expect(replies.map(entry => entry.taskId)).toEqual([next.taskId]);
      expect(app.tasks.list(next.botId)).toHaveLength(2);
    } finally {
      await app.close();
    }
  } finally {
    if (seed.exitCode === null && seed.signalCode === null) { seed.kill('SIGKILL'); await stopped(seed); }
    await rm(dir, { recursive: true, force: true });
  }
});

test('SIGKILL after a recall commits settles the task as cancelled and never runs it again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-recall-drill-'));
  try {
    const seed = worker('seed', dir);
    const boundary = await message<Boundary>(seed, 'boundary');
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');

    // Read after the process died: the recall and the cancellation intent were committed together.
    const product = new ProductStore(join(dir, 'product.sqlite'));
    try {
      const task = product.get<TaskRecord>('task', boundary.taskId)!;
      expect(task).toMatchObject({ status: 'cancelled', cancellationPending: true });
      expect(task.messageRecalledAt).toBeTruthy();
      const recalled = product.chat(task.botId).find(entry => entry.taskId === task.taskId && entry.role === 'user');
      expect(recalled).toMatchObject({ content: '', recalledAt: task.messageRecalledAt });
    } finally {
      product.db.close();
    }

    const recover = worker('recover', dir, boundary.taskId);
    const evidence = await message<Evidence>(recover, 'recovered');
    await stopped(recover);
    expect(evidence.task).toMatchObject({ status: 'cancelled', cancellationPending: false });
    expect(evidence.task.response).toBeUndefined();
    expect(evidence.messages.filter(entry => entry.role === 'assistant')).toEqual([]);
    expect(evidence.messages.find(entry => entry.role === 'user')?.recalledAt).toBe(evidence.task.messageRecalledAt);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
