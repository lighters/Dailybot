import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import {
  asRecord,
  ConnectorError,
  type ConnectorWriteProcess,
  type ProcessOutput,
} from './contract.js';
import { CONNECTOR_RESPONSE_BYTES, connectorFailure } from './http.js';

export const PROCESS_TIMEOUT_MS = 30_000;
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
    if (message.id === MCP_INITIALIZE_ID) {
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

/** The process client a plugin gets; the target (program, directory, environment) is fixed by the framework. */
export function createConnectorProcess(target: ProcessTarget): ConnectorWriteProcess {
  return {
    run: async (args, options) => launch(target, args, { input: options?.stdin, write: false }).output,
    runOnce: async (args, options) => launch(target, args, { input: options?.stdin, write: true }).output,
    callMcpTool: async (args, tool, input) => callMcpTool(target, args, tool, input, false),
    callMcpToolOnce: async (args, tool, input) => callMcpTool(target, args, tool, input, true),
  };
}
