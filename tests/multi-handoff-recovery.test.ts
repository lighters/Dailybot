import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

type Boundary = { event: 'boundary'; parentTaskId: string; childTaskIds: string[] };
type Evidence = {
  event: 'recovered';
  parent: TaskRecord;
  children: TaskRecord[];
  outbox: { run_id: string; task_id: string; state: string }[];
  userMessages: number[];
};

function worker(mode: 'seed' | 'recover', dir: string, parentTaskId = '') {
  return fork(fileURLToPath(new URL('../scripts/multi-handoff-worker.ts', import.meta.url)), [mode, dir, parentTaskId], {
    execPath: process.execPath,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}

function message<T extends Boundary | Evidence>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const capture = (data: Buffer) => {
      stderr = (stderr + data).slice(-16000);
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener('message', received);
      child.removeListener('exit', exited);
      child.stderr?.removeListener('data', capture);
    };
    const received = (value: unknown) => {
      if (value && typeof value === 'object' && 'event' in value && value.event === event) {
        cleanup();
        resolve(value as T);
      }
    };
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(new Error(`Worker exited ${code ?? signal} before ${event}: ${stderr}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.stderr?.on('data', capture);
    child.on('message', received);
    child.once('exit', exited);
  });
}

function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => child.once('exit', () => resolve()));
}

test('第二个助手交办后强杀宿主，恢复时沿用两个原任务，不重复第一个', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-multi-handoff-'));
  const workers: ChildProcess[] = [];
  try {
    const seed = worker('seed', dir);
    workers.push(seed);
    const boundary = await message<Boundary>(seed, 'boundary');
    expect(boundary.childTaskIds).toHaveLength(2);
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');

    const product = new ProductStore(join(dir, 'product.sqlite'));
    try {
      const [first, second] = boundary.childTaskIds.map(id => product.get<TaskRecord>('task', id));
      expect(first?.status).toBe('succeeded');
      expect(second?.status).toBe('queued');
    } finally {
      product.close();
    }

    const recover = worker('recover', dir, boundary.parentTaskId);
    workers.push(recover);
    const evidence = await message<Evidence>(recover, 'recovered');
    expect(evidence.parent.status).toBe('succeeded');
    expect(evidence.children.map(child => child.taskId)).toEqual(boundary.childTaskIds);
    expect(evidence.children.map(child => child.status)).toEqual(['succeeded', 'succeeded']);
    expect(evidence.userMessages).toEqual([1, 1]);
    expect(evidence.outbox.filter(row => boundary.childTaskIds.includes(row.task_id))).toHaveLength(2);
    expect(evidence.parent.response).toContain('会议助手');
    expect(evidence.parent.response).toContain('研究助手');
  } finally {
    for (const child of workers) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});
