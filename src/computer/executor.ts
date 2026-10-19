import { spawn } from 'node:child_process';

export const COMMAND_KILL_GRACE_MS = 5_000;
export const COMMAND_OUTPUT_KEEP_BYTES = 65_536;
export const COMMAND_OUTPUT_FLUSH_MS = 1_000;
/** After the shell exits, how long output from children still holding the pipe is read before the command ends. */
export const COMMAND_OUTPUT_DRAIN_MS = 1_000;

export interface ExecuteRequest {
  command: string;
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  onStart(pid: number): void;
  onOutput(tail: string, truncated: boolean): void;
}

export interface ExecuteResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
  outputTruncated: boolean;
  startFailed: boolean;
}

export interface ExecutorPort {
  run(request: ExecuteRequest): Promise<ExecuteResult>;
}

/** Keeps the end of the combined output as valid UTF-8 of at most `COMMAND_OUTPUT_KEEP_BYTES`. */
class OutputTail {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  push(chunk: Buffer) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size > COMMAND_OUTPUT_KEEP_BYTES * 2) this.compact();
  }

  text(): string {
    this.compact();
    let bytes = Buffer.from(Buffer.concat(this.chunks).toString('utf8'));
    if (bytes.length > COMMAND_OUTPUT_KEEP_BYTES) {
      this.truncated = true;
      bytes = bytes.subarray(bytes.length - COMMAND_OUTPUT_KEEP_BYTES);
      let start = 0;
      // Skip UTF-8 continuation bytes so the kept tail starts on a character boundary.
      while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
      bytes = bytes.subarray(start);
    }
    return bytes.toString('utf8');
  }

  private compact() {
    const all = Buffer.concat(this.chunks);
    if (all.length > COMMAND_OUTPUT_KEEP_BYTES) {
      this.truncated = true;
      this.chunks = [all.subarray(all.length - COMMAND_OUTPUT_KEEP_BYTES)];
    } else {
      this.chunks = [all];
    }
    this.size = this.chunks[0].length;
  }
}

function withoutHostVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !key.startsWith('DAILYBOT_') && key !== 'NODE_OPTIONS')
  );
}

function killGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group already exited.
  }
}

/** Runs a command through the user's shell as its own process group, so stop and timeout reach its children. */
export class LocalExecutor implements ExecutorPort {
  constructor(private readonly options: { shell: string; loginShell: boolean }) {}

  run(request: ExecuteRequest): Promise<ExecuteResult> {
    const startedAt = Date.now();
    // One stream keeps stdout and stderr in the order the command wrote them, as a terminal shows it.
    const script = `exec 2>&1\n${request.command}`;
    const args = this.options.loginShell ? ['-l', '-c', script] : ['-c', script];
    const tail = new OutputTail();
    return new Promise(resolve => {
      const child = spawn(this.options.shell, args, {
        cwd: request.cwd,
        env: withoutHostVariables(process.env),
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let timedOut = false;
      let lastFlush = 0;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        if (!child.pid || graceTimer) return;
        killGroup(child.pid, 'SIGTERM');
        graceTimer = setTimeout(() => child.pid && killGroup(child.pid, 'SIGKILL'), COMMAND_KILL_GRACE_MS);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, request.timeoutMs);
      const onAbort = () => stop();
      request.signal.addEventListener('abort', onAbort, { once: true });
      if (request.signal.aborted) stop();
      const onData = (chunk: Buffer) => {
        tail.push(chunk);
        const now = Date.now();
        if (now - lastFlush >= COMMAND_OUTPUT_FLUSH_MS) {
          lastFlush = now;
          request.onOutput(tail.text(), tail.truncated);
        }
      };
      child.stdout.on('data', onData);
      if (child.pid) request.onStart(child.pid);
      let finished = false;
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: Pick<ExecuteResult, 'exitCode' | 'signal' | 'startFailed'>) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (drainTimer) clearTimeout(drainTimer);
        if (graceTimer) clearTimeout(graceTimer);
        request.signal.removeEventListener('abort', onAbort);
        const output = tail.text();
        request.onOutput(output, tail.truncated);
        resolve({ ...result, timedOut, durationMs: Date.now() - startedAt, output, outputTruncated: tail.truncated });
      };
      child.on('error', () => finish({ exitCode: null, signal: null, startFailed: true }));
      child.on('close', (code, signal) => finish({ exitCode: code, signal, startFailed: false }));
      // 'close' waits for every holder of stdout, including background or setsid'd children the group kill cannot
      // reach; the command ends with its shell, so stop reading shortly after the shell exits.
      child.on('exit', (code, signal) => {
        drainTimer = setTimeout(() => {
          child.stdout.destroy();
          finish({ exitCode: code, signal, startFailed: false });
        }, COMMAND_OUTPUT_DRAIN_MS);
      });
    });
  }
}
