import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

type Boundary = { event: 'boundary'; sourceId: string; retryId: string };
type Recovered = {
  event: 'recovered'; task: TaskRecord; source: TaskRecord; same?: string;
  tasks: number; replies: number; liveCalls: number;
};
function worker(mode: string, dir: string, sourceId = '', retryId = '') {
  return fork(fileURLToPath(new URL('../scripts/simulation-retry-worker.ts', import.meta.url)), [mode, dir, sourceId, retryId], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
}
function message<T extends Boundary | Recovered>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Simulation retry worker timed out: ${stderr}`));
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
      reject(new Error(`Simulation retry worker exited ${code}: ${stderr}`));
    });
  });
}
async function stopped(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => child.once('exit', () => resolve()));
}
for (const boundary of ['admit', 'recall']) {
  test(`SIGKILL after simulation re-answer ${boundary} preserves one admission and its cancellation intent`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dailybot-simulation-recovery-'));
    const children: ChildProcess[] = [];
    try {
      const seed = worker(boundary, dir);
      children.push(seed);
      const reached = await message<Boundary>(seed, 'boundary');
      seed.kill('SIGKILL');
      await stopped(seed);
      expect(seed.signalCode).toBe('SIGKILL');
      const recover = worker('recover', dir, reached.sourceId, reached.retryId);
      children.push(recover);
      const result = await message<Recovered>(recover, 'recovered');
      await stopped(recover);
      expect(result.tasks).toBe(2);
      expect(result.source.simulationRetryTaskId).toBe(reached.retryId);
      expect(result.task.simulationRetryOf).toBe(reached.sourceId);
      expect(result.task.status).toBe(boundary === 'admit' ? 'succeeded' : 'cancelled');
      expect(result.replies).toBe(boundary === 'admit' ? 1 : 0);
      expect(result.liveCalls).toBe(boundary === 'admit' ? 1 : 0);
      if (boundary === 'admit') {
        expect(result.same).toBe(reached.retryId);
        expect(result.task.goalContext).toEqual(result.source.goalContext);
        expect(result.task.goalContext?.[0]).toMatchObject({ goalId: 'synthetic-goal', revision: 1, title: '原目标' });
        expect(result.task.goalsOmitted).toBe(2);
      } else expect(result.task.messageRecalledAt).toBeTruthy();
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
          await stopped(child);
        }
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
}
