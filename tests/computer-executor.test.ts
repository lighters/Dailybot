import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { LocalExecutor, type ExecuteRequest } from '../src/computer/executor.js';

let cwd: string;
const executor = new LocalExecutor({ shell: '/bin/sh', loginShell: false });

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'dailybot-executor-'));
});

afterEach(() => {
  delete process.env.DAILYBOT_SECRET;
  rmSync(cwd, { recursive: true, force: true });
});

function request(command: string, extra: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return {
    command,
    cwd,
    timeoutMs: 10_000,
    signal: new AbortController().signal,
    onStart: () => {},
    onOutput: () => {},
    ...extra,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('runs a command and merges stdout and stderr', async () => {
  let pid = 0;
  const result = await executor.run(request('printf a; printf b 1>&2; printf c', { onStart: value => (pid = value) }));
  expect(result).toMatchObject({ exitCode: 0, output: 'abc', outputTruncated: false, timedOut: false, startFailed: false });
  expect(pid).toBeGreaterThan(0);
});

test('reports a non-zero exit code', async () => {
  expect((await executor.run(request('exit 3'))).exitCode).toBe(3);
});

test('keeps only the last 64 KiB of mixed output', async () => {
  const seen: string[] = [];
  const result = await executor.run(
    request('head -c 200000 /dev/urandom; printf END', { onOutput: tail => seen.push(tail) })
  );
  expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(65_536);
  expect(result.output.endsWith('END')).toBe(true);
  expect(result.outputTruncated).toBe(true);
  expect(Buffer.from(result.output).toString()).toBe(result.output);
  expect(seen.at(-1)).toBe(result.output);
});

test('timeout kills the whole process group', async () => {
  const result = await executor.run(request('sleep 30 & echo $!; wait', { timeoutMs: 300 }));
  expect(result.timedOut).toBe(true);
  const background = Number(result.output.trim());
  expect(background).toBeGreaterThan(0);
  await expect.poll(() => alive(background), { timeout: 1_000 }).toBe(false);
});

test('abort stops the command', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  const result = await executor.run(request('sleep 30', { signal: controller.signal }));
  expect(result.exitCode).toBeNull();
  expect(result.signal).not.toBeNull();
  expect(result.timedOut).toBe(false);
});

test('does not pass DAILYBOT variables', async () => {
  process.env.DAILYBOT_SECRET = 'x';
  const result = await executor.run(request('env'));
  expect(result.output).not.toContain('DAILYBOT_SECRET');
  expect(result.output).toContain('PATH=');
});

test('reports a missing working directory as a start failure', async () => {
  const result = await executor.run(request('echo hi', { cwd: join(cwd, 'missing') }));
  expect(result.startFailed).toBe(true);
});

test('a background child that keeps stdout open does not hold the command after the shell exits', async () => {
  const started = Date.now();
  const result = await executor.run(request('sleep 20 & echo started'));
  expect(result).toMatchObject({ exitCode: 0, timedOut: false });
  expect(result.output).toContain('started');
  expect(Date.now() - started).toBeLessThan(5_000);
});

test('a detached grandchild cannot keep a timed-out command running', async () => {
  const script = 'import os,time\nif os.fork()==0:\n  os.setsid(); time.sleep(20)';
  const started = Date.now();
  const result = await executor.run(request(`python3 -c '${script}'; sleep 20`, { timeoutMs: 300 }));
  expect(result.timedOut).toBe(true);
  expect(Date.now() - started).toBeLessThan(5_000);
});
