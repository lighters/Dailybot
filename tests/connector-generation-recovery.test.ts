import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { ConnectionBinding } from '../src/connectors/framework/service.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';
const worker = fileURLToPath(new URL('./fixtures/connector-generation-worker.ts', import.meta.url));
function message<T>(child: ChildProcess, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker did not reach ${event}`)), WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', (value: T & { event: string }) => {
      if (value.event === event) { clearTimeout(timer); resolve(value); }
    });
  });
}
it('SIGKILL during replacement login never publishes that generation and restart removes its stale QR', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-login-crash-'));
  const children: ChildProcess[] = [];
  let loginPid: number | undefined;
  try {
    const sender = fork(worker, ['send', dir], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    children.push(sender);
    const boundary = await message<{ pid: number; directory: string; binding: ConnectionBinding }>(sender, 'boundary');
    loginPid = boundary.pid;
    const killed = new Promise(resolve => sender.once('exit', resolve));
    sender.kill('SIGKILL');
    await killed;
    const reader = fork(worker, ['recover', dir], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    children.push(reader);
    const recovered = await message<{ account: { principalKey: string }; binding: ConnectionBinding }>(reader, 'recovered');
    expect(recovered.account.principalKey).toBe('account-a');
    expect(recovered.binding).toEqual(boundary.binding);
    expect(existsSync(join(boundary.directory, 'login-qr.png'))).toBe(false);
  } finally {
    for (const child of children) child.kill('SIGKILL');
    // This pid came from this test's still-live subprocess, never from persisted production state.
    if (loginPid) { try { process.kill(-loginPid, 'SIGKILL'); } catch { /* already exited */ } }
    await rm(dir, { recursive: true, force: true });
  }
});
