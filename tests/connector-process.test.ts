import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectorError } from '../src/connectors/framework/contract.js';
import { createConnectorProcess, type ProcessTarget } from '../src/connectors/framework/process.js';

const PROGRAM = fileURLToPath(new URL('./fixtures/connector-program.mjs', import.meta.url));
const SHORT_TIMEOUT_MS = 500;
// Node itself can take seconds to start on a loaded machine.
const WAIT = { timeout: 10_000 };

let dir: string;
const target = (extra: Partial<ProcessTarget> = {}): ProcessTarget => ({
  command: process.execPath,
  cwd: dir,
  env: { PATH: process.env.PATH ?? '' },
  ...extra,
});

async function failure(promise: Promise<unknown>): Promise<ConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error('expected a ConnectorError');
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-process-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('connector process', () => {
  it('runs the program with an argument array, stdin and only the environment it was given', async () => {
    process.env.DAILYBOT_TEST_LEAK = 'host-secret';
    try {
      const program = createConnectorProcess(target({ env: { PATH: '', HOME: dir } }));
      const output = await program.run([PROGRAM, 'env', '--stdin', '$(whoami); rm -rf /'], { stdin: '你好' });
      expect(output.exitCode).toBe(0);
      const seen = JSON.parse(output.stdout);
      expect(seen.args).toEqual(['--stdin', '$(whoami); rm -rf /']);
      expect(seen.stdin).toBe('你好');
      expect(seen.env).toEqual({ HOME: dir });
      expect(output.stdout).not.toContain('host-secret');
    } finally {
      delete process.env.DAILYBOT_TEST_LEAK;
    }
  });

  it('hands a failing exit code and its message to the plugin to interpret', async () => {
    const output = await createConnectorProcess(target()).run([PROGRAM, 'fail']);
    expect(output).toEqual({ exitCode: 3, stdout: '', stderr: 'not logged in' });
  });

  it('says the program is missing instead of failing obscurely', async () => {
    const error = await failure(createConnectorProcess(target({ command: join(dir, 'missing') })).run([]));
    expect(error.kind).toBe('unavailable');
    expect(error.message).toContain('找不到连接器程序');
  });

  it('stops a program that runs past the timeout; a write that started is uncertain, a read unavailable', async () => {
    const program = createConnectorProcess(target({ timeoutMs: SHORT_TIMEOUT_MS }));
    expect((await failure(program.run([PROGRAM, 'hang', join(dir, 'read.pid')]))).kind).toBe('unavailable');
    expect((await failure(program.runOnce([PROGRAM, 'hang', join(dir, 'write.pid')]))).kind).toBe('uncertain');
  });

  it('kills the program when the call is cancelled', async () => {
    const controller = new AbortController();
    const pidFile = join(dir, 'cancel.pid');
    const running = failure(createConnectorProcess(target({ signal: controller.signal })).run([PROGRAM, 'hang', pidFile]));
    await vi.waitFor(() => readFile(pidFile, 'utf8'), WAIT);
    controller.abort();
    expect((await running).kind).toBe('unavailable');
    await vi.waitFor(async () => expect(alive(Number(await readFile(pidFile, 'utf8')))).toBe(false), WAIT);
  });

  it('a cancel also kills what the program itself started', async () => {
    const controller = new AbortController();
    const pidFile = join(dir, 'grandchild.pid');
    const running = failure(createConnectorProcess(target({ signal: controller.signal })).run([PROGRAM, 'parent', pidFile]));
    await vi.waitFor(() => readFile(pidFile, 'utf8'), WAIT);
    controller.abort();
    expect((await running).kind).toBe('unavailable');
    await vi.waitFor(async () => expect(alive(Number(await readFile(pidFile, 'utf8')))).toBe(false), WAIT);
  });

  it('refuses output beyond the size limit', async () => {
    expect((await failure(createConnectorProcess(target()).run([PROGRAM, 'flood']))).kind).toBe('unavailable');
  });

  it('calls one tool on a stdio MCP server, ignoring its logs and its own requests', async () => {
    const program = createConnectorProcess(target());
    const result = await program.callMcpTool([PROGRAM, 'mcp'], 'search_messages', { chat: 'c1', query: '周报' });
    const text = (result as { content: { text: string }[] }).content[0].text;
    expect(JSON.parse(text)).toEqual({ name: 'search_messages', arguments: { chat: 'c1', query: '周报' } });
    expect((await failure(program.callMcpTool([PROGRAM, 'mcp'], 'refuse', {}))).kind).toBe('invalid');
  });

  it('an MCP write that errors after the call was sent is uncertain; one that never started is unavailable', async () => {
    const program = createConnectorProcess(target());
    const sent = await program.callMcpToolOnce([PROGRAM, 'mcp'], 'send_message', { chat: 'c1' });
    expect((sent as { content: { text: string }[] }).content[0].text).toContain('send_message');
    expect((await failure(program.callMcpToolOnce([PROGRAM, 'mcp'], 'refuse', {}))).kind).toBe('uncertain');
    expect((await failure(program.callMcpToolOnce([PROGRAM, 'mcp'], 'tool_error', {}))).kind).toBe('uncertain');
    expect((await failure(program.callMcpToolOnce([PROGRAM, 'fail'], 'send_message', {}))).kind).toBe('unavailable');
    // A read hands an isError result to the plugin to interpret.
    expect(await program.callMcpTool([PROGRAM, 'mcp'], 'tool_error', {})).toMatchObject({ isError: true });
  });

  it('an MCP server that exits without answering is unavailable', async () => {
    expect((await failure(createConnectorProcess(target()).callMcpTool([PROGRAM, 'fail'], 'x', {}))).kind)
      .toBe('unavailable');
  });
});
