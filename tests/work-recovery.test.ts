import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

function worker(mode: string, dataDir: string) {
  const child = fork(resolve('scripts/work-recovery-worker.ts'), [mode, dataDir], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let errors = ''; child.stderr?.on('data', chunk => { errors += String(chunk); });
  return { child, message: new Promise<Record<string, any>>((accept, reject) => {
    const timer = setTimeout(() => reject(new Error(`Worker timeout: ${errors}`)), WORKER_MESSAGE_TIMEOUT_MS);
    child.once('message', message => { clearTimeout(timer); accept(message as Record<string, any>); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); if (code) reject(new Error(`Worker exit ${code}: ${errors}`)); });
  }) };
}
function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => child.once('exit', () => resolve()));
}
it('SIGKILL after one child completes preserves its result and resumes only the unfinished durable child', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-work-kill-')); const children: ChildProcess[] = [];
  try {
    const seed = worker('seed', dir); children.push(seed.child);
    const boundary = await seed.message; expect(boundary.event).toBe('boundary'); expect(boundary.reserved).toBe(12);
    const killed = exited(seed.child); seed.child.kill('SIGKILL'); await killed;
    const resume = worker('resume', dir); children.push(resume.child);
    const recovered = await resume.message; await exited(resume.child);
    expect(recovered.event).toBe('recovered'); expect(recovered.taskCount).toBe(2); expect(recovered.mappings).toBe(2);
    expect(recovered.replies).toEqual([1, 1]); expect(recovered.reserved).toBe(12);
    expect(recovered.recovery.children.results).toHaveLength(2); expect(recovered.recovery.children.status).toBe('partial');
    const replay = worker('resume', dir); children.push(replay.child);
    const repeated = await replay.message; await exited(replay.child);
    expect(repeated.calls).toBe(recovered.calls); expect(repeated.replies).toEqual([1, 1]); expect(repeated.reserved).toBe(12);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { const done = exited(child); child.kill('SIGKILL'); await done; }
    await rm(dir, { recursive: true, force: true });
  }
});
