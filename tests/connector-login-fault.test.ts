import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LoginView } from '../src/connectors/framework/login.js';

const WORKER = fileURLToPath(new URL('./fixtures/connector-login-fault-worker.ts', import.meta.url));
const WORKER_TIMEOUT_MS = 12_000;
let dir: string;
let child: ChildProcess | undefined;

interface FaultResult extends LoginView {
  injected: boolean;
  nonBlocking: boolean;
  discarded: boolean;
  completed: boolean;
  childAlive: boolean;
  qrExists: boolean;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-login-fault-'));
});

afterEach(async () => {
  child?.kill('SIGKILL');
  const pid = await readFile(join(dir, 'login.pid'), 'utf8').catch(() => '');
  if (pid) {
    try {
      process.kill(-Number(pid), 'SIGKILL');
    } catch {
      // The login's own cancellation normally ended its process group already.
    }
  }
  await rm(dir, { recursive: true, force: true });
});

type FaultMode = 'lstat' | 'open' | 'stat' | 'read' | 'close' | 'fifo' | 'late';

function runFault(mode: FaultMode): Promise<{ code: number | null; result?: FaultResult; stderr: string }> {
  const worker = fork(WORKER, [dir, mode], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  child = worker;
  return new Promise((resolve, reject) => {
    let result: FaultResult | undefined;
    let stderr = '';
    const timeout = setTimeout(() => {
      worker.kill('SIGKILL');
      reject(new Error(`Login fault worker did not finish: ${stderr}`));
    }, WORKER_TIMEOUT_MS);
    worker.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    worker.on('message', (message: FaultResult) => { result = message; });
    worker.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    worker.once('close', code => {
      clearTimeout(timeout);
      resolve({ code, result, stderr });
    });
  });
}

describe('QR polling file failures', () => {
  it.each(['lstat', 'open', 'stat', 'read', 'close'] as const)(
    'a QR %s error fails only the login, cleans up and leaves its host alive',
    async mode => {
      const outcome = await runFault(mode);
      expect(outcome.stderr).not.toContain('SYNTHETIC_QR_IO_FAULT');
      expect(outcome.code).toBe(0);
      expect(outcome.result).toMatchObject({
        state: 'failed', qr: false, injected: true, discarded: true, completed: false, childAlive: false, qrExists: false,
      });
      expect(outcome.result?.message).toContain('无法读取登录二维码');
    }
  );

  it('a QR read that finishes after the login was cancelled does not bring the stale QR back', async () => {
    const outcome = await runFault('late');
    expect(outcome.code).toBe(0);
    expect(outcome.result).toMatchObject({
      state: 'cancelled', qr: false, injected: true, discarded: true, completed: false, childAlive: false, qrExists: false,
    });
  });

  it('a FIFO replacing the QR between lstat and open cannot block cancellation or survive cleanup', async () => {
    const outcome = await runFault('fifo');
    expect(outcome.code).toBe(0);
    expect(outcome.result).toMatchObject({
      state: 'cancelled', qr: false, injected: true, nonBlocking: true,
      discarded: true, completed: false, childAlive: false, qrExists: false,
    });
  });
});
