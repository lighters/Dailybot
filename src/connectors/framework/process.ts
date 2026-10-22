import { spawn } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  asRecord,
  clip,
  ConnectorError,
  type ConnectorProcess,
  type ConnectorWriteProcess,
  type ProcessOutput,
} from './contract.js';
import { CONNECTOR_RESPONSE_BYTES, connectorFailure } from './http.js';

export const PROCESS_TIMEOUT_MS = 30_000;
/** The program's TMPDIR, under its state directory: the only place readOutputFile reads from. */
export const PROCESS_TMP_DIR = 'tmp';
/** The largest file readOutputFile reads; a larger one is refused unread (only its first few KiB would be used). */
export const PROCESS_OUTPUT_FILE_BYTES = 256 * 1024;
// Some filesystems keep modification times to the whole second, so the start is rounded down to one.
const MTIME_GRANULARITY_MS = 1000;
const OUTPUT_FILE = {
  outside: '程序给出的文件不在这个连接器自己的目录里，没有读取',
  notFile: '程序给出的不是普通文件，没有读取',
  stale: '程序给出的文件不是这次运行写出的，没有读取',
  tooLarge: `程序写出的文件超过 ${PROCESS_OUTPUT_FILE_BYTES / 1024} KiB，没有读取`,
  missing: '找不到程序写出的文件',
};
const STDERR_BYTES = 64 * 1024;
const MCP_PROTOCOL_VERSION = '2025-06-18';
const MCP_INITIALIZE_ID = 1;
const MCP_CALL_ID = 2;
const MISSING = '找不到连接器程序：请确认已经安装，或在设置 → 连接里填写程序的完整路径';

/** Where and how the plugin's program runs; built by the service, never by plugin code. */
export interface ProcessTarget {
  command: string;
  cwd: string;
  /** The whole environment: nothing else of the host's is inherited. */
  env: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface Launched {
  output: Promise<ProcessOutput>;
  send(text: string): void;
  /** Ends the program on purpose; `output` then resolves with a null exit code. */
  stop(): void;
}

function launch(
  target: ProcessTarget,
  args: readonly string[],
  options: { input?: string; interactive?: boolean; write: boolean; onStdout?: (text: string) => void; onSpawn?: () => void }
): Launched {
  if (args.some(arg => arg.includes('\0'))) throw connectorFailure('invalid');
  const piped = options.input !== undefined || options.interactive === true;
  // No shell and its own process group, so a timeout or cancel can end everything it started.
  const child = spawn(target.command, [...args], {
    cwd: target.cwd,
    env: { ...target.env },
    shell: false,
    detached: true,
    windowsHide: true,
    stdio: [piped ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  const kill = () => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  };
  const output = new Promise<ProcessOutput>((resolve, reject) => {
    let started = false;
    let settled = false;
    let stdoutBytes = 0;
    const stdout: Buffer[] = [];
    let stderr = Buffer.alloc(0);
    const decoder = new StringDecoder('utf8');
    // Once a write's program has started, it may already have acted.
    const failed = () => connectorFailure(options.write && started ? 'uncertain' : 'unavailable');
    const settle = (error: ConnectorError | undefined, exitCode: number | null = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      target.signal?.removeEventListener('abort', onAbort);
      kill();
      if (error) reject(error);
      else resolve({ exitCode, stdout: Buffer.concat(stdout).toString('utf8'), stderr: stderr.toString('utf8') });
    };
    const onAbort = () => settle(failed());
    const timer = setTimeout(() => settle(failed()), target.timeoutMs ?? PROCESS_TIMEOUT_MS);
    target.signal?.addEventListener('abort', onAbort, { once: true });
    if (target.signal?.aborted) settle(failed());
    child.once('spawn', () => {
      started = true;
      options.onSpawn?.();
    });
    child.once('error', error => {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT' && !started;
      settle(missing ? new ConnectorError('unavailable', MISSING) : failed());
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > CONNECTOR_RESPONSE_BYTES) return settle(failed());
      stdout.push(chunk);
      options.onStdout?.(decoder.write(chunk));
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < STDERR_BYTES) stderr = Buffer.concat([stderr, chunk]).subarray(0, STDERR_BYTES);
    });
    child.once('close', code => settle(undefined, code));
  });
  // A program that exits before reading its input must not crash the host with EPIPE.
  child.stdin?.on('error', () => undefined);
  if (options.input !== undefined) child.stdin?.end(options.input);
  return {
    output,
    send: text => {
      child.stdin?.write(text);
    },
    stop: kill,
  };
}

/**
 * Start a stdio MCP server, initialise it, call one tool and stop it. For a write, once the call has gone out any
 * failure, a JSON-RPC error or an isError result may still have acted, so it is 'uncertain' and gets reconciled.
 */
async function callMcpTool(
  target: ProcessTarget,
  args: readonly string[],
  tool: string,
  input: Record<string, unknown>,
  write: boolean
): Promise<unknown> {
  let buffer = '';
  let called = false;
  const failed = (kind: 'invalid' | 'unavailable') => connectorFailure(write && called ? 'uncertain' : kind);
  let answer: (value: unknown) => void = () => undefined;
  let refuse: (error: unknown) => void = () => undefined;
  const result = new Promise<unknown>((resolve, reject) => {
    answer = resolve;
    refuse = reject;
  });
  const onMessage = (line: string) => {
    let message: Record<string, unknown>;
    try {
      message = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    // Requests and notifications from the server carry a method; only responses to our two ids matter.
    if ('method' in message) return;
    if (message.error !== undefined) return refuse(failed('invalid'));
    // A second initialize answer (a buggy or replaying server) must not send the call again: for a write, twice.
    if (message.id === MCP_INITIALIZE_ID && !called) {
      session.send(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      const call = { jsonrpc: '2.0', id: MCP_CALL_ID, method: 'tools/call', params: { name: tool, arguments: input } };
      called = true;
      session.send(`${JSON.stringify(call)}\n`);
    } else if (message.id === MCP_CALL_ID) {
      if (write && asRecord(message.result).isError === true) return refuse(failed('invalid'));
      answer(message.result);
    }
  };
  const session = launch(target, args, {
    interactive: true,
    write: false,
    onStdout: text => {
      buffer += text;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line) onMessage(line);
      }
    },
  });
  // Exiting before the answer is as unusable as failing.
  session.output.then(
    () => refuse(failed('unavailable')),
    error => refuse(write && called ? connectorFailure('uncertain') : error)
  );
  const initialize = {
    jsonrpc: '2.0',
    id: MCP_INITIALIZE_ID,
    method: 'initialize',
    params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'Dailybot', version: '1' } },
  };
  session.send(`${JSON.stringify(initialize)}\n`);
  try {
    return await result;
  } finally {
    session.stop();
  }
}

/**
 * A long-running program the framework itself watches (a QR login): no stdin, ended by `stop()`, the target's
 * signal or its timeout. Whatever it started is killed with it, and when it exits on its own.
 */
export function startProcess(
  target: ProcessTarget,
  args: readonly string[],
  onSpawn: () => void
): Pick<Launched, 'output' | 'stop'> {
  const { output, stop } = launch(target, args, { write: false, onSpawn });
  return { output, stop };
}

function within(root: string, file: string): boolean {
  const path = relative(root, file);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

const refuse = (message: string) => new ConnectorError('invalid', message);

/** A filesystem call on the output file; a file that vanished or changed underneath it is a readable refusal. */
async function checked<T>(step: Promise<T>, message: string): Promise<T> {
  try {
    return await step;
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? new ConnectorError('unavailable', OUTPUT_FILE.missing) : refuse(message);
  }
}

/** Where `file` resolves now, if it is still inside the real tmp, which is still inside the real state directory. */
async function resolvedInTmp(stateDir: string, tmp: string, file: string): Promise<boolean> {
  const [realState, realTmp, realFile] = await checked(
    Promise.all([realpath(stateDir), realpath(tmp), realpath(file)]),
    OUTPUT_FILE.outside
  );
  return within(realState, realTmp) && within(realTmp, realFile);
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/**
 * The program's temporary output under `<stateDir>/tmp` (its TMPDIR), read once and deleted. The rest of the state
 * directory holds the program's own login and settings, which it may rewrite during a run, so they are never read or
 * deleted. The path comes from the program's output; it is checked by name and again after resolving links, the file
 * is opened without following a link and must still be the file that was checked, with no other hard link (which
 * could be a file elsewhere). It is deleted only once the opened file proved to be that file, and only if the path
 * still resolves inside tmp to it right before the unlink.
 */
async function readOutputFile(
  stateDir: string,
  path: string,
  since: number | undefined
): Promise<{ text: string; truncated: boolean }> {
  if (!path || path.includes('\0') || path.split(/[\\/]/u).includes('..')) throw refuse(OUTPUT_FILE.outside);
  const tmp = join(stateDir, PROCESS_TMP_DIR);
  const file = resolve(stateDir, path);
  if (!within(tmp, file)) throw refuse(OUTPUT_FILE.outside);
  const info = await checked(lstat(file), OUTPUT_FILE.notFile);
  if (!info.isFile() || info.nlink !== 1) throw refuse(OUTPUT_FILE.notFile);
  // tmp or a directory below it may itself be a link out of the state directory.
  if (!(await resolvedInTmp(stateDir, tmp, file))) throw refuse(OUTPUT_FILE.outside);
  // A file from before the run (an earlier output) is not its answer.
  if (since === undefined || info.mtimeMs < Math.floor(since / MTIME_GRANULARITY_MS) * MTIME_GRANULARITY_MS) {
    throw refuse(OUTPUT_FILE.stale);
  }
  // O_NONBLOCK keeps a FIFO swapped in after the check from blocking the open.
  const handle = await checked(open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK), OUTPUT_FILE.notFile);
  let proven = false;
  try {
    const opened = await checked(handle.stat(), OUTPUT_FILE.notFile);
    if (!opened.isFile() || opened.nlink !== 1 || !sameFile(opened, info)) throw refuse(OUTPUT_FILE.notFile);
    proven = true;
    if (opened.size > PROCESS_OUTPUT_FILE_BYTES) throw refuse(OUTPUT_FILE.tooLarge);
    const bytes = Buffer.alloc(opened.size);
    const { bytesRead } = await checked(handle.read(bytes, 0, opened.size, 0), OUTPUT_FILE.notFile);
    const [text, truncated] = clip(new TextDecoder('utf-8').decode(bytes.subarray(0, bytesRead)));
    return { text, truncated };
  } finally {
    await handle.close();
    // The program's temporary output is not kept, read or not; unlink never follows a link at the last step.
    if (proven) await removeIfSame(stateDir, tmp, file, info);
  }
}

/**
 * Unlinks `file` only if, right now, the path still names the checked file inside tmp. A failed check or unlink
 * leaves the file: deletion is housekeeping, and the read's answer stands either way.
 */
async function removeIfSame(stateDir: string, tmp: string, file: string, info: Stats): Promise<void> {
  try {
    const now = await lstat(file);
    if (now.isFile() && sameFile(now, info) && (await resolvedInTmp(stateDir, tmp, file))) await unlink(file);
  } catch {
    // Already gone or no longer resolvable: nothing of ours is left to delete.
  }
}

/**
 * The process client a plugin gets; the target (program, directory, environment) is fixed by the framework. Its
 * `cwd` is the connector's state directory; readOutputFile reads only below its PROCESS_TMP_DIR.
 */
export function createConnectorProcess(target: ProcessTarget): ConnectorWriteProcess & ConnectorProcess {
  // When each read run started, keyed by the output it returned; a forged or foreign output has no entry.
  const runStarts = new WeakMap<ProcessOutput, number>();
  return {
    run: async (args, options) => {
      const startedAt = Date.now();
      const output = await launch(target, args, { input: options?.stdin, write: false }).output;
      runStarts.set(output, startedAt);
      return output;
    },
    runOnce: async (args, options) => launch(target, args, { input: options?.stdin, write: true }).output,
    callMcpTool: async (args, tool, input) => callMcpTool(target, args, tool, input, false),
    callMcpToolOnce: async (args, tool, input) => callMcpTool(target, args, tool, input, true),
    readOutputFile: async (path, from) => readOutputFile(target.cwd, path, runStarts.get(from)),
  };
}
