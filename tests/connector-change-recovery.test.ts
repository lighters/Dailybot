import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';
import type { RecoveredState } from './fixtures/connector-change-worker.js';

const worker = fileURLToPath(new URL('./fixtures/connector-change-worker.ts', import.meta.url));
const children: ChildProcess[] = [];
let dir: string;

function message<T>(child: ChildProcess, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => reject(new Error(`worker did not reach ${event}: ${stderr}`)), WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', (value: T & { event: string }) => {
      if (value.event === event) { clearTimeout(timer); resolve(value); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`worker exited ${code} before ${event}: ${stderr}`)); });
  });
}

function start(mode: string): ChildProcess {
  const child = fork(worker, [mode, dir], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  children.push(child);
  return child;
}

async function killedAtBoundary(mode: string): Promise<RecoveredState> {
  const changing = start(mode);
  await message(changing, 'boundary');
  const killed = new Promise(resolve => changing.once('exit', resolve));
  changing.kill('SIGKILL');
  await killed;
  return message<RecoveredState>(start('recover'), 'recovered');
}

afterEach(async () => {
  for (const child of children) child.kill('SIGKILL');
  children.length = 0;
  await rm(dir, { recursive: true, force: true });
});

it('SIGKILL after the replacement secret is written but before its install record: restart completes the switch', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-switch-'));
  const recovered = await killedAtBoundary('install-crash');
  // Never the new secret under the old account: the record names account b, whose secret the read then uses.
  expect(recovered.install).toEqual({ principalKey: 'app:b', status: 'connected' });
  expect(recovered.resource).toBe('Bearer synthetic-b');
  // Account a's grants were checked against a's access; they do not carry over to b.
  expect(recovered.grants).toBe(0);
  expect(recovered.secret).toBe('present');
});

it('SIGKILL after retrying a pending disconnect fails: restart preserves the intent and finishes disconnecting', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-retry-disconnect-'));
  const recovered = await killedAtBoundary('uninstall-retry-crash');
  expect(recovered.install).toBeUndefined();
  expect(recovered.grants).toBe(0);
  expect(recovered.secret).toBe('absent');
});

it('SIGKILL after the secret is deleted but before the install record: restart completes the disconnect', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-disconnect-'));
  const recovered = await killedAtBoundary('uninstall-crash');
  expect(recovered.install).toBeUndefined();
  expect(recovered.grants).toBe(0);
  expect(recovered.secret).toBe('absent');
});
