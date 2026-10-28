import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

type Boundary = { event: 'boundary'; taskId: string; digest: TaskRecord['digest'] };
type Recovered = {
  event: 'recovered'; task: TaskRecord; replayDigest: TaskRecord['digest']; repeatedTaskId: string; changedRefused: boolean;
  tasks: string[]; messages: { role: string; taskId: string }[]; outbox: { run_id: string; task_id: string; state: string }[];
};

function worker(mode: 'seed' | 'recover', dir: string, taskId = '') {
  return fork(fileURLToPath(new URL('../scripts/digest-recovery-worker.ts', import.meta.url)), [mode, dir, taskId], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}

function message<T extends Boundary | Recovered>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const capture = (chunk: Buffer) => { stderr = (stderr + chunk).slice(-16000); };
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', exited);
      child.stderr?.off('data', capture);
    };
    const receive = (value: unknown) => {
      if (value && typeof value === 'object' && 'event' in value && value.event === event) {
        cleanup();
        resolve(value as T);
      }
    };
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(new Error(`Digest worker exited ${code ?? signal} before ${event}: ${stderr}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Digest worker timed out before ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', receive);
    child.once('exit', exited);
    child.stderr?.on('data', capture);
  });
}

function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => child.once('exit', () => resolve()));
}

test('publish后新增读取证据并SIGKILL，重启同参数保留首次结果且不重复任务、条目或回复', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-digest-recovery-'));
  const workers: ChildProcess[] = [];
  try {
    const seed = worker('seed', dir);
    workers.push(seed);
    const boundary = await message<Boundary>(seed, 'boundary');
    expect(boundary.digest?.[0].source.verified).toBe(false);
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');
    const recover = worker('recover', dir, boundary.taskId);
    workers.push(recover);
    const result = await message<Recovered>(recover, 'recovered');
    expect(result.task.status).toBe('succeeded');
    expect(result.task.taskId).toBe(boundary.taskId);
    expect(result.task.digestRequestFingerprint).toMatch(/^[a-f0-9]{64}$/u);
    expect(result.task.digest).toEqual(boundary.digest);
    expect(result.replayDigest).toEqual(boundary.digest);
    expect(result.repeatedTaskId).toBe(boundary.taskId);
    expect(result.changedRefused).toBe(true);
    expect(result.tasks).toEqual([boundary.taskId]);
    expect(result.messages).toEqual([
      { role: 'user', taskId: boundary.taskId }, { role: 'assistant', taskId: boundary.taskId },
    ]);
    expect(result.outbox).toEqual([{ run_id: boundary.taskId, task_id: boundary.taskId, state: 'settled' }]);
    await stopped(recover);
    expect(recover.exitCode).toBe(0);
  } finally {
    for (const child of workers) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    await Promise.all(workers.map(stopped));
    await rm(dir, { recursive: true, force: true });
  }
});
