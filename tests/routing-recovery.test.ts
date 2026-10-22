import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

const WORKER = fileURLToPath(new URL('../scripts/routing-recovery-worker.ts', import.meta.url));

interface CallRow {
  provider: string;
  status: string;
}
interface BoundaryMessage {
  event: 'boundary';
  modelRoute: NonNullable<TaskRecord['modelRoute']>;
}
interface RecoveredMessage {
  event: 'recovered';
  task: TaskRecord;
  calls: CallRow[];
}

let dir: string;
const children: ChildProcess[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-routing-recovery-'));
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await rm(dir, { recursive: true, force: true });
});

function spawnWorker(mode: 'seed' | 'recover'): ChildProcess {
  const child = fork(WORKER, [mode, join(dir, 'app')], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  children.push(child);
  return child;
}

function nextMessage<T extends { event: string }>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => reject(new Error(`worker timeout waiting for ${event}: ${stderr}`)), WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', (message: T) => {
      if (message.event !== event) return;
      clearTimeout(timer);
      resolve(message);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(`worker exited before ${event}: ${stderr}`));
    });
  });
}

test('SIGKILL during fallback recovers on the frozen route without extra reservations', async () => {
  const seed = spawnWorker('seed');
  const boundary = await nextMessage<BoundaryMessage>(seed, 'boundary');
  const killed = new Promise<void>((resolve) => seed.once('exit', () => resolve()));
  seed.kill('SIGKILL');
  await killed;
  expect(boundary.modelRoute.candidates.map((candidate) => candidate.providerId)).toEqual(['fake-a', 'fake-b']);

  const recover = spawnWorker('recover');
  const recovered = await nextMessage<RecoveredMessage>(recover, 'recovered');
  const { task, calls } = recovered;
  expect(task.modelRoute).toEqual(boundary.modelRoute);
  expect(calls.filter((call) => call.provider === 'fake-a').map((call) => call.status)).toEqual(['error']);
  expect(calls.filter((call) => call.provider === 'fake-b')[0].status).toBe('interrupted');
  expect(task.status).toBe('succeeded');
  expect(task.modelUsage?.providerId).toBe('fake-b');
  expect(calls.length).toBeLessThanOrEqual(task.maxRequests);
});
