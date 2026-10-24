import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import type { UserQuestion } from '../src/contracts/questions.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

const WORKER = fileURLToPath(new URL('../scripts/group-drafts-worker.ts', import.meta.url));

let dir: string;
const children: ChildProcess[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-drafts-drill-'));
});
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await rm(dir, { recursive: true, force: true });
});

function worker(mode: string): ChildProcess {
  const child = fork(WORKER, [mode, dir], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  children.push(child);
  return child;
}

function message<T extends { event: string }>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-16000);
    });
    const timer = setTimeout(() => reject(new Error(`worker timeout waiting for ${event}: ${stderr}`)), WORKER_MESSAGE_TIMEOUT_MS);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`worker exited ${code ?? signal} before ${event}: ${stderr}`));
    });
    child.on('message', (value: T) => {
      if (value.event !== event) return;
      clearTimeout(timer);
      resolve(value);
    });
  });
}

async function killAtBoundary(mode: string): Promise<string> {
  const seed = worker(mode);
  const { taskId } = await message<{ event: 'boundary'; taskId: string }>(seed, 'boundary');
  const exited = new Promise(resolve => seed.once('exit', resolve));
  seed.kill('SIGKILL');
  await exited;
  return taskId;
}

test('SIGKILL after a group answer is admitted, before its run: restart runs that message once and the card stays answered', async () => {
  const admitted = await killAtBoundary('seed-answer');
  const recovered = await message<{
    event: 'recovered'; followUp: TaskRecord; card: UserQuestion; answered: string[]; userMessages: string[]; hostChat: number;
  }>(worker('recover-answer'), 'recovered');
  expect(recovered.followUp).toMatchObject({ taskId: admitted, origin: 'group', status: 'succeeded' });
  expect(recovered.answered).toEqual([admitted]);
  expect(recovered.card).toMatchObject({ status: 'answered', answerTaskId: admitted });
  expect(recovered.userMessages.filter(taskId => taskId === admitted)).toHaveLength(1);
  expect(recovered.hostChat).toBe(0);
});

test('SIGKILL after a group 继续修改 is admitted: restart gives exactly one next version linked to the result', async () => {
  const admitted = await killAtBoundary('seed-rework');
  const recovered = await message<{
    event: 'recovered'; parent: TaskRecord; children: TaskRecord[]; first: Deliverable; next: Deliverable[]; reworks: string[];
    versions: { id: string; version: number; previousId?: string }[];
  }>(worker('recover-rework'), 'recovered');
  expect(recovered.parent).toMatchObject({ taskId: admitted, status: 'succeeded' });
  expect(recovered.reworks).toEqual([admitted]);
  expect(recovered.children).toHaveLength(1);
  expect(recovered.children[0]).toMatchObject({ revisionOf: recovered.first.id, status: 'succeeded' });
  expect(recovered.next).toHaveLength(1);
  expect(recovered.versions).toEqual([
    { id: recovered.first.id, version: 1 },
    { id: recovered.next[0].id, version: 2, previousId: recovered.first.id },
  ]);
});
