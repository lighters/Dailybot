import { isIP } from 'node:net';
import type { Duplex } from 'node:stream';
import { connect } from 'node:tls';
import { ConnectorError, type ConnectorImap, type ImapPart } from './contract.js';
import { CONNECTOR_RESPONSE_BYTES, CONNECTOR_TIMEOUT_MS, connectorFailure } from './http.js';

export type SocketConnect = (target: { host: string; port: number }) => Duplex;

const CRLF = Buffer.from('\r\n');
const LITERAL_END = /\{(\d+)\}$/u;
const PREAUTH_REFUSED = '邮箱服务器未经登录就预先认证了这个连接，无法确认是你填写的账号，Dailybot 不使用这种连接';
const LOGIN_REFUSED ='邮箱账号或应用专用密码不正确，请在设置 → 连接里重新填写';

/** Implicit TLS (port 993) with the certificate checked; there is no plain-text or STARTTLS fallback. */
export const connectTls: SocketConnect = ({ host, port }) =>
  connect({ host, port, servername: isIP(host) ? undefined : host, minVersion: 'TLSv1.2', rejectUnauthorized: true });

export interface ImapTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  connect: SocketConnect;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** A string as an IMAP quoted string when it is plain ASCII, otherwise as a literal. */
function astring(value: string): ImapPart {
  return /^[\x20-\x7e]*$/u.test(value) ? `"${value.replace(/[\\"]/gu, match => `\\${match}`)}"` : { literal: value };
}

class ImapConnection {
  private buffer = Buffer.alloc(0);
  private received = 0;
  private failure: ConnectorError | undefined;
  private wake: () => void = () => undefined;
  private sequence = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private socket: Duplex, private timeoutMs: number) {
    socket.on('data', (chunk: Buffer) => {
      this.received += chunk.length;
      this.buffer = Buffer.concat([this.buffer, chunk]);
      if (this.received > CONNECTOR_RESPONSE_BYTES) this.fail(connectorFailure('unavailable'));
      this.wake();
    });
    socket.on('error', () => this.fail(connectorFailure('unavailable')));
    socket.on('close', () => this.fail(connectorFailure('unavailable')));
  }

  fail(error: ConnectorError): void {
    this.failure ??= error;
    this.socket.destroy();
    this.wake();
  }

  close(): void {
    if (this.failure) return;
    this.failure = connectorFailure('unavailable');
    this.socket.destroy();
  }

  /** One response line, with any literals it announces read in full; CRLF removed. */
  private async line(): Promise<Buffer> {
    let from = 0;
    for (;;) {
      const end = this.buffer.indexOf(CRLF, from);
      if (end >= 0) {
        const literal = LITERAL_END.exec(this.buffer.subarray(from, end).toString('latin1'));
        if (!literal) {
          const line = this.buffer.subarray(0, end);
          this.buffer = this.buffer.subarray(end + CRLF.length);
          return line;
        }
        const after = end + CRLF.length + Number(literal[1]);
        if (this.buffer.length >= after) {
          from = after;
          continue;
        }
      }
      if (this.failure) throw this.failure;
      await new Promise<void>(resolve => {
        this.wake = resolve;
      });
    }
  }

  private send(text: string | Buffer): void {
    if (this.failure) throw this.failure;
    this.socket.write(text);
  }

  async greeting(): Promise<void> {
    const line = (await this.within(this.line())).toString('latin1');
    // PREAUTH means the server picked an identity before our LOGIN; it may not be the account the user entered.
    if (/^\* PREAUTH\b/iu.test(line)) throw new ConnectorError('unavailable', PREAUTH_REFUSED);
    if (!/^\* OK\b/iu.test(line)) throw connectorFailure('unavailable');
  }

  /** Every command, literal handshakes included, must finish within the timeout. */
  private async within<T>(work: Promise<T>): Promise<T> {
    const timer = setTimeout(() => this.fail(connectorFailure('unavailable')), this.timeoutMs);
    try {
      return await work;
    } finally {
      clearTimeout(timer);
    }
  }

  command(parts: readonly ImapPart[]): Promise<Buffer> {
    // Checked before anything is sent: a line break would start a second command.
    if (parts.some(part => typeof part === 'string' && /[\r\n]/u.test(part))) {
      return Promise.reject(new ConnectorError('invalid', '邮箱命令里不能有换行'));
    }
    // One command at a time: responses are read off a single stream.
    const run = this.queue.then(() => {
      this.received = 0;
      return this.within(this.exchange(`D${++this.sequence}`, parts));
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async exchange(tag: string, parts: readonly ImapPart[]): Promise<Buffer> {
    const untagged: Buffer[] = [];
    const finish = async (): Promise<Buffer | undefined> => {
      const line = await this.line();
      const text = line.toString('latin1');
      if (!text.startsWith(`${tag} `)) {
        if (text.startsWith('* ')) untagged.push(line);
        return undefined;
      }
      if (/^\S+ OK\b/iu.test(text)) return Buffer.concat(untagged.flatMap(item => [item, CRLF]));
      throw connectorFailure('invalid');
    };
    let pending = `${tag} `;
    for (const part of parts) {
      if (typeof part === 'string') {
        pending += part;
        continue;
      }
      const bytes = Buffer.from(part.literal, 'utf8');
      this.send(`${pending}{${bytes.length}}\r\n`);
      pending = '';
      // Wait for the server's go-ahead; a tagged reply instead means it refused the command.
      for (;;) {
        const line = await this.line();
        const text = line.toString('latin1');
        if (text.startsWith('+')) break;
        if (text.startsWith(`${tag} `)) throw connectorFailure('invalid');
        if (text.startsWith('* ')) untagged.push(line);
      }
      this.send(bytes);
    }
    this.send(`${pending}\r\n`);
    for (;;) {
      const done = await finish();
      if (done) return done;
    }
  }

  async login(user: string, password: string): Promise<void> {
    try {
      await this.command(['LOGIN ', astring(user), ' ', astring(password)]);
    } catch (error) {
      // NO to LOGIN is the server refusing the account or password; the password never enters the message.
      if (error instanceof ConnectorError && error.kind === 'invalid') throw new ConnectorError('needs_reauth', LOGIN_REFUSED);
      throw error;
    }
  }

  /** Polite end: LOGOUT is flushed before the socket closes, and a server that never closes is cut off later. */
  logout(): void {
    if (this.failure) return;
    this.failure = connectorFailure('unavailable');
    this.socket.end(`D${++this.sequence} LOGOUT\r\n`);
    setTimeout(() => this.socket.destroy(), this.timeoutMs).unref();
  }
}

/** Open, log in, let the plugin run its commands, log out. One session per call; nothing stays connected. */
export async function withImapSession<T>(target: ImapTarget, use: (imap: ConnectorImap) => Promise<T>): Promise<T> {
  let socket: Duplex;
  try {
    socket = target.connect({ host: target.host, port: target.port });
  } catch {
    throw connectorFailure('unavailable');
  }
  const connection = new ImapConnection(socket, target.timeoutMs ?? CONNECTOR_TIMEOUT_MS);
  const onAbort = () => connection.fail(connectorFailure('unavailable'));
  target.signal?.addEventListener('abort', onAbort, { once: true });
  if (target.signal?.aborted) onAbort();
  try {
    await connection.greeting();
    await connection.login(target.user, target.password);
    const result = await use({ command: parts => connection.command(parts) });
    connection.logout();
    return result;
  } finally {
    target.signal?.removeEventListener('abort', onAbort);
    connection.close();
  }
}
