import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { UserQuestion } from '../src/contracts/questions.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

const WORKER = fileURLToPath(new URL('../scripts/question-recovery-worker.ts', import.meta.url));

let dir: string;
const children: ChildProcess[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-question-drill-'));
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await rm(dir, { recursive: true, force: true });
});

function spawnWorker(args: string[]): ChildProcess {
  const child = fork(WORKER, args, { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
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
  });
}

test('SIGKILL after the card is saved but before the tool result: the replay lands on the same single card', async () => {
  const asker = spawnWorker(['ask', dir]);
  const { taskId } = await nextMessage<{ event: 'boundary'; taskId: string }>(asker, 'boundary');
  const exited = new Promise(resolve => asker.once('exit', resolve));
  asker.kill('SIGKILL');
  await exited;

  const recovered = await nextMessage<{ event: 'recovered'; task: TaskRecord; cards: UserQuestion[]; toolResult: string }>(
    spawnWorker(['recover', dir, taskId]),
    'recovered'
  );
  expect(recovered.cards).toHaveLength(1);
  expect(recovered.cards[0]).toMatchObject({ taskId, status: 'pending', revision: 1 });
  expect(recovered.task.questionId).toBe(recovered.cards[0].questionId);
  expect(recovered.task.status).toBe('succeeded');
  expect(JSON.parse(recovered.toolResult)).toEqual({ asked: true, questionId: recovered.cards[0].questionId });
});
