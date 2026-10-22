import { existsSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECTOR_BODY_CHARACTERS, ConnectorError } from '../src/connectors/framework/contract.js';
import {
  createConnectorProcess,
  PROCESS_OUTPUT_FILE_BYTES,
  type ProcessTarget,
} from '../src/connectors/framework/process.js';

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

  it('an MCP write is sent once even when the server answers initialize twice', async () => {
    const calls = join(dir, 'calls.log');
    await createConnectorProcess(target()).callMcpToolOnce([PROGRAM, 'mcp', calls], 'send_message', { chat: 'c1' });
    expect(await readFile(calls, 'utf8')).toBe('send_message\n');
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

describe('reading a file the program wrote', () => {
  let outside: string;

  beforeEach(async () => {
    outside = await mkdtemp(join(tmpdir(), 'dailybot-connector-outside-'));
  });

  afterEach(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  type Client = ReturnType<typeof createConnectorProcess>;

  /** One run that saves a file, like wecom-cli saving a long body; the output names the run for readOutputFile. */
  async function written(program: Client, file: string, text = '正文', times = 1) {
    const output = await program.run([PROGRAM, 'write', file, text, String(times)]);
    return { file: JSON.parse(output.stdout).file_path as string, output };
  }

  async function refusal(promise: Promise<unknown>): Promise<ConnectorError> {
    const error = await failure(promise);
    // The reason is readable and never names a local path.
    expect(error.message).toMatch(/[一-鿿]/u);
    expect(error.message).not.toContain(dir);
    expect(error.message).not.toContain(outside);
    return error;
  }

  it('reads a file the program just wrote in the state directory\'s tmp once, then deletes it', async () => {
    const program = createConnectorProcess(target());
    const { file, output } = await written(program, join(dir, 'tmp', 'body.md'), '本周完成：接入企业微信');
    expect(await program.readOutputFile(file, output)).toEqual({ text: '本周完成：接入企业微信', truncated: false });
    expect(existsSync(file)).toBe(false);
    expect((await refusal(program.readOutputFile(file, output))).kind).toBe('unavailable');
  });

  it('a path relative to the state directory is read there, below tmp, and long text is cut', async () => {
    const program = createConnectorProcess(target());
    const { output } = await written(program, join(dir, 'tmp', 'docs', 'long.txt'), '字', CONNECTOR_BODY_CHARACTERS + 10);
    const { text, truncated } = await program.readOutputFile('tmp/docs/long.txt', output);
    expect(truncated).toBe(true);
    expect(Array.from(text)).toHaveLength(CONNECTOR_BODY_CHARACTERS + 1);
  });

  it('refuses a file the program rewrote during this run outside tmp, such as its login, and keeps it', async () => {
    const program = createConnectorProcess(target());
    const token = await written(program, join(dir, 'token.json'), '{"token":"t"}');
    const nested = await written(program, join(dir, 'config', 'auth.json'), '{"token":"t"}');
    expect((await refusal(program.readOutputFile(token.file, token.output))).message).toContain('不在');
    expect((await refusal(program.readOutputFile(nested.file, nested.output))).kind).toBe('invalid');
    expect(await readFile(token.file, 'utf8')).toBe('{"token":"t"}');
    expect(await readFile(nested.file, 'utf8')).toBe('{"token":"t"}');
  });

  it('refuses everything when tmp itself is a link out of the state directory', async () => {
    const program = createConnectorProcess(target());
    await symlink(outside, join(dir, 'tmp'));
    const { file, output } = await written(program, join(outside, 'body.md'), 'secret');
    expect((await refusal(program.readOutputFile(join(dir, 'tmp', 'body.md'), output))).message).toContain('不在');
    expect(await readFile(file, 'utf8')).toBe('secret');
  });

  it('refuses a file outside the state directory and leaves it alone', async () => {
    const program = createConnectorProcess(target());
    const { file, output } = await written(program, join(outside, 'secret.txt'), 'secret');
    expect((await refusal(program.readOutputFile(file, output))).kind).toBe('invalid');
    expect(await readFile(file, 'utf8')).toBe('secret');
  });

  it('refuses any path with .., even one that would land back inside', async () => {
    const program = createConnectorProcess(target());
    await written(program, join(dir, 'tmp', 'body.md'));
    const { output } = await written(program, join(outside, 'secret.txt'), 'secret');
    expect((await refusal(program.readOutputFile(`${dir}/tmp/../tmp/body.md`, output))).kind).toBe('invalid');
    expect((await refusal(program.readOutputFile(`${dir}/../${basename(outside)}/secret.txt`, output))).kind).toBe('invalid');
    expect(existsSync(join(dir, 'tmp', 'body.md'))).toBe(true);
    expect(existsSync(join(outside, 'secret.txt'))).toBe(true);
  });

  it('refuses a symlink, a file under a linked directory and a directory', async () => {
    const program = createConnectorProcess(target());
    const { file: secret, output } = await written(program, join(outside, 'secret.txt'), 'secret');
    await mkdir(join(dir, 'tmp', 'folder'), { recursive: true });
    await symlink(secret, join(dir, 'tmp', 'body.md'));
    await symlink(outside, join(dir, 'tmp', 'linked'));
    expect((await refusal(program.readOutputFile(join(dir, 'tmp', 'body.md'), output))).message).toContain('不是普通文件');
    expect((await refusal(program.readOutputFile(join(dir, 'tmp', 'linked', 'secret.txt'), output))).message).toContain('不在');
    expect((await refusal(program.readOutputFile(join(dir, 'tmp', 'folder'), output))).kind).toBe('invalid');
    expect(existsSync(join(dir, 'tmp', 'body.md'))).toBe(true);
    expect(await readFile(secret, 'utf8')).toBe('secret');
  });

  it('refuses a hard link to another file, and deletes neither name', async () => {
    const program = createConnectorProcess(target());
    const { file: secret, output } = await written(program, join(outside, 'secret.txt'), 'secret');
    await mkdir(join(dir, 'tmp'));
    await link(secret, join(dir, 'tmp', 'body.md'));
    expect((await refusal(program.readOutputFile(join(dir, 'tmp', 'body.md'), output))).message).toContain('不是普通文件');
    expect(existsSync(join(dir, 'tmp', 'body.md'))).toBe(true);
    expect(await readFile(secret, 'utf8')).toBe('secret');
  });

  it('refuses a file over the size limit unread and does not keep it', async () => {
    const program = createConnectorProcess(target());
    const { file, output } = await written(program, join(dir, 'tmp', 'big.txt'), 'x', PROCESS_OUTPUT_FILE_BYTES + 1);
    expect((await refusal(program.readOutputFile(file, output))).message).toContain(`${PROCESS_OUTPUT_FILE_BYTES / 1024} KiB`);
    expect(existsSync(file)).toBe(false);
  });

  it('refuses a file from before the run it is read for, and keeps it', async () => {
    const program = createConnectorProcess(target());
    const old = join(dir, 'tmp', 'earlier.md');
    await mkdir(join(dir, 'tmp'));
    await writeFile(old, '上一次的输出');
    const hourAgo = new Date(Date.now() - 3_600_000);
    await utimes(old, hourAgo, hourAgo);
    const { output } = await written(program, join(dir, 'tmp', 'body.md'));
    expect((await refusal(program.readOutputFile(old, output))).message).toContain('不是这次运行');
    expect(await readFile(old, 'utf8')).toBe('上一次的输出');
  });

  it('only an output this client\'s own run returned names a run: anything else is refused and the file kept', async () => {
    const program = createConnectorProcess(target());
    const other = createConnectorProcess(target());
    const { file, output } = await written(program, join(dir, 'tmp', 'body.md'));
    const forged = { exitCode: 0, stdout: output.stdout, stderr: '' };
    expect((await refusal(program.readOutputFile(file, forged))).message).toContain('不是这次运行');
    expect((await refusal(other.readOutputFile(file, output))).message).toContain('不是这次运行');
    expect(existsSync(file)).toBe(true);
    // A later run, a write included, does not move the run this output came from.
    await program.runOnce([PROGRAM, 'env']);
    expect((await program.readOutputFile(file, output)).text).toBe('正文');
  });

  it('a file that vanishes mid-read is a readable refusal, so two reads of one file never throw anything else', async () => {
    const program = createConnectorProcess(target());
    const { file, output } = await written(program, join(dir, 'tmp', 'body.md'));
    const reads = await Promise.allSettled([program.readOutputFile(file, output), program.readOutputFile(file, output)]);
    for (const read of reads) {
      if (read.status === 'rejected') expect(read.reason).toBeInstanceOf(ConnectorError);
      else expect(read.value.text).toBe('正文');
    }
    expect(reads.some(read => read.status === 'fulfilled')).toBe(true);
    expect(existsSync(file)).toBe(false);
  });
});
