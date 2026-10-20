import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { ExternalAction } from '../src/connectors/framework/actions.js';

const WORKER = fileURLToPath(new URL('../scripts/connector-write-worker.ts', import.meta.url));
const WORKER_TIMEOUT_MS = 20_000;
const TEST_TIMEOUT_MS = 45_000;

interface RecoveredMessage {
  event: 'recovered';
  actions: ExternalAction[];
  posts: number;
}

let dir: string;
const children: ChildProcess[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-drill-'));
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await rm(dir, { recursive: true, force: true });
});

function spawnWorker(mode: 'send-landed' | 'send-lost' | 'recover'): ChildProcess {
  const child = fork(WORKER, [mode, dir], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  children.push(child);
  return child;
}

function nextMessage<T extends { event: string }>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => reject(new Error(`worker timeout waiting for ${event}: ${stderr}`)), WORKER_TIMEOUT_MS);
    child.on('message', (message: T) => {
      if (message.event !== event) return;
      clearTimeout(timer);
      resolve(message);
    });
  });
}

async function killAtPost(mode: 'send-landed' | 'send-lost') {
  const sender = spawnWorker(mode);
  await nextMessage(sender, 'boundary');
  const exited = new Promise(resolve => sender.once('exit', resolve));
  sender.kill('SIGKILL');
  await exited;
}

async function recover(): Promise<RecoveredMessage> {
  return nextMessage<RecoveredMessage>(spawnWorker('recover'), 'recovered');
}

test('a host killed after the comment landed finds it by its marker and does not send again', async () => {
  await killAtPost('send-landed');
  const { actions, posts } = await recover();
  expect(actions).toEqual([expect.objectContaining({ status: 'succeeded', receipt: expect.objectContaining({ id: '1' }) })]);
  expect(posts).toBe(0);
  expect(JSON.parse(await readFile(join(dir, 'remote-comments.json'), 'utf8'))).toHaveLength(1);
}, TEST_TIMEOUT_MS);

test('a host killed before the comment landed keeps the outcome unknown instead of declaring it unsent', async () => {
  await killAtPost('send-lost');
  const { actions, posts } = await recover();
  expect(actions).toEqual([expect.objectContaining({ status: 'outcome_unknown' })]);
  expect(posts).toBe(0);
}, TEST_TIMEOUT_MS);
