import { constants } from 'node:fs';
import { lstat, open, rm } from 'node:fs/promises';
import { AppError } from '../../contracts/domain.js';
import { ConnectorError, type ProcessOutput } from './contract.js';
import { startProcess, type ProcessTarget } from './process.js';

/** The longest a QR login may wait for the scan; wecom-cli and dayuan-lite both wait 5 minutes themselves. */
export const LOGIN_TIMEOUT_MS = 5 * 60_000;
/** How often the session looks for the QR image the program writes. */
const LOGIN_POLL_MS = 500;
/** A QR PNG is a few KiB; anything larger is not served. */
const LOGIN_QR_BYTES = 512 * 1024;
/** The file name, inside the connector's state directory, the program is told to write its QR to. */
export const LOGIN_QR_FILE = 'login-qr.png';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// The IEND chunk (length 0, type, CRC) every complete PNG ends with; a file still being written lacks it.
const PNG_END = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const LOGIN_QR_FAILED = '无法读取登录二维码，已停止，请重新扫码';
const LOGIN_FAILED = '登录没有完成，请重新扫码';
const LOGIN_TIMED_OUT = `等待扫码超过 ${LOGIN_TIMEOUT_MS / 60_000} 分钟，已停止，请重新开始`;

export type LoginState = 'starting' | 'waiting_for_scan' | 'verifying' | 'done' | 'failed' | 'cancelled';

/** What Settings shows; the QR itself is fetched separately and only while `qr` is true. */
export interface LoginView {
  state: LoginState | 'idle' | 'installing';
  message?: string;
  /** A QR image is ready; `qrVersion` changes whenever the program writes a new one. */
  qr: boolean;
  qrVersion: number;
  expiresAt?: string;
}

interface LoginRun {
  /** Where the program runs; the session adds its own signal and timeout. */
  target: ProcessTarget;
  args: readonly string[];
  /** The absolute path the program was told to write the QR to; the only file the session reads. */
  qrFile: string;
  /** After the program exits 0: re-check the login and save the install. A thrown AppError's message is shown. */
  complete(signal: AbortSignal): Promise<void>;
  /** After a failure or cancel, e.g. remove a state directory this session created. */
  discard(): Promise<void>;
  timeoutMs?: number;
  pollMs?: number;
  now?: () => number;
}

function completePng(bytes: Buffer): boolean {
  return bytes.length > PNG_SIGNATURE.length + PNG_END.length
    && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    && bytes.subarray(bytes.length - PNG_END.length).equals(PNG_END);
}

/**
 * Nothing to read this time: the program has not written the QR yet (or its directory is gone), or the path was
 * pointed at a symlink between lstat and open. Any other error is a fault of the file itself and ends the login.
 */
function unlessAbsent(error: unknown): undefined {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return undefined;
  throw error;
}

/**
 * The QR the program wrote, or undefined. Only a regular file (never a symlink, so the path cannot be pointed at
 * another file), within the size cap and a complete PNG is read; it is served as an image, nothing else. The open
 * never follows a symlink or blocks (a FIFO put in the file's place would otherwise hold the read for ever), and the
 * opened handle is checked again, since what lstat saw may have been replaced.
 */
async function readQr(file: string, seen: number | undefined): Promise<{ bytes: Buffer; mtime: number } | undefined> {
  const info = await lstat(file).catch(unlessAbsent);
  if (!info?.isFile() || info.size > LOGIN_QR_BYTES || info.mtimeMs === seen) return undefined;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(unlessAbsent);
  if (!handle) return undefined;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > LOGIN_QR_BYTES) return undefined;
    const bytes = Buffer.alloc(opened.size);
    const { bytesRead } = await handle.read(bytes, 0, opened.size, 0);
    const read = bytes.subarray(0, bytesRead);
    return completePng(read) ? { bytes: read, mtime: info.mtimeMs } : undefined;
  } finally {
    await handle.close();
  }
}

/** One QR login: the program runs until it exits, is cancelled or times out; its state lives only in memory. */
export class LoginSession {
  private state: LoginState = 'starting';
  private message: string | undefined;
  private qr: Buffer | undefined;
  private qrMtime: number | undefined;
  private qrVersion = 0;
  private reason: 'cancel' | 'timeout' | 'qr' | undefined;
  private polling = false;
  /** Set as soon as the session starts ending; a poll that finishes during the cleanup must not bring a QR back. */
  private ending = false;
  private readonly controller = new AbortController();
  private expiresAt: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private poller: NodeJS.Timeout | undefined;
  /** Settles when the session has ended and cleaned up. */
  readonly finished: Promise<void>;

  constructor(private run: LoginRun) {
    const timeoutMs = run.timeoutMs ?? LOGIN_TIMEOUT_MS;
    // The session's own timer ends the login; the process timeout is only a backstop should that timer not fire.
    const target = { ...run.target, signal: this.controller.signal, timeoutMs: timeoutMs * 2 };
    // The wait and the QR polling start once the program is running; a program that never starts has neither.
    const watch = () => {
      if (this.state !== 'starting' || this.reason) return;
      this.expiresAt = (run.now ?? Date.now)() + timeoutMs;
      this.timer = setTimeout(() => this.stop('timeout'), timeoutMs);
      this.poller = setInterval(() => void this.poll(), run.pollMs ?? LOGIN_POLL_MS);
    };
    let output: Promise<ProcessOutput>;
    try {
      output = startProcess(target, run.args, watch).output;
    } catch (error) {
      // spawn() itself refused (e.g. an unusable path): the same readable failure as one that exits at once.
      output = Promise.reject(error);
    }
    this.finished = output.then(
      result => (result.exitCode === 0 && !this.reason ? this.verify() : this.end(this.failure(result.exitCode))),
      (error: unknown) => this.end(this.failure(undefined, error))
    );
  }

  active(): boolean {
    return this.state === 'starting' || this.state === 'waiting_for_scan' || this.state === 'verifying';
  }

  view(): LoginView {
    return {
      state: this.state,
      ...(this.message ? { message: this.message } : {}),
      qr: this.qr !== undefined,
      qrVersion: this.qrVersion,
      ...(this.active() && this.expiresAt ? { expiresAt: new Date(this.expiresAt).toISOString() } : {}),
    };
  }

  image(): Buffer | undefined {
    return this.qr;
  }

  /** Ends the login or its verification; publication checks this same cancellation signal. */
  stop(reason: 'cancel' | 'timeout'): void {
    if (!this.active()) return;
    this.reason = reason;
    this.controller.abort();
  }

  /** The session is still looking for the QR: the program runs, nothing has been scanned and no end has begun. */
  private watching(): boolean {
    return !this.ending && (this.state === 'starting' || this.state === 'waiting_for_scan');
  }

  /**
   * The only place a QR file fault is caught: it ends the login with its own readable failure instead of leaving the
   * interval's promise unhandled (which would end the host). Once an end has begun, the fault adds nothing.
   */
  private async poll(): Promise<void> {
    if (this.polling || !this.watching()) return;
    this.polling = true;
    try {
      const found = await readQr(this.run.qrFile, this.qrMtime);
      if (found && this.watching()) {
        this.qr = found.bytes;
        this.qrMtime = found.mtime;
        this.qrVersion += 1;
        this.state = 'waiting_for_scan';
      }
    } catch {
      if (!this.reason && this.watching()) {
        this.reason = 'qr';
        this.controller.abort();
      }
    } finally {
      this.polling = false;
    }
  }

  private failure(exitCode: number | null | undefined, error?: unknown): LoginState {
    if (this.reason === 'cancel') return 'cancelled';
    if (this.reason === 'timeout') this.message = LOGIN_TIMED_OUT;
    else if (this.reason === 'qr') this.message = LOGIN_QR_FAILED;
    else if (error instanceof ConnectorError) this.message = error.message;
    else this.message = exitCode ? `${LOGIN_FAILED}（退出码 ${exitCode}）` : LOGIN_FAILED;
    return 'failed';
  }

  private async verify(): Promise<void> {
    this.state = 'verifying';
    clearInterval(this.poller);
    this.qr = undefined;
    try {
      await this.run.complete(this.controller.signal);
    } catch (error) {
      if (this.reason) return this.end(this.failure(undefined, error));
      this.message = error instanceof AppError ? error.message : LOGIN_FAILED;
      return this.end('failed');
    }
    return this.end('done');
  }

  private stopWatching(): void {
    clearTimeout(this.timer);
    clearInterval(this.poller);
    this.qr = undefined;
  }

  private async end(state: LoginState): Promise<void> {
    this.ending = true;
    this.stopWatching();
    // A stale QR must not be shown again, nor scanned later from the state directory.
    await rm(this.run.qrFile, { force: true }).catch(() => undefined);
    if (state !== 'done') await this.run.discard().catch(() => undefined);
    this.state = state;
  }
}
