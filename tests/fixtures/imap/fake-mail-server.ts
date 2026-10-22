import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

export const USER = 'me@example.com';
export const PASSWORD = 'app-pass-16chars';

export interface FakeMessage {
  uid: number;
  flags: string[];
  /** YYYY-MM-DD; SINCE compares against it. */
  day: string;
  from: string;
  subject: string;
  size: number;
  header: Buffer;
  structure: string;
  /** Section ('TEXT', '1', '1.2'…) to raw bytes. */
  parts: Record<string, Buffer>;
}

export interface ReceivedCommand {
  /** The command text; each literal is replaced by \0. */
  line: string;
  literals: string[];
}

const LITERAL = '\u0000';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function day(imapDate: string): string {
  const [d, m, y] = imapDate.split('-');
  return `${y}-${String(MONTHS.indexOf(m ?? '') + 1).padStart(2, '0')}-${(d ?? '').padStart(2, '0')}`;
}

/** A scripted read-only IMAP server over plain TCP: LOGIN, LIST, EXAMINE, UID SEARCH, UID FETCH, LOGOUT. */
export class FakeMailServer {
  received: ReceivedCommand[] = [];
  /** A test changes it to act as a rebuilt folder. */
  uidValidity = 1;
  /** A test sets it to make LOGIN fail, as a revoked app password does. */
  refuseLogin = false;
  private server: Server;

  constructor(
    private mailboxes: Record<string, FakeMessage[]>,
    private listLines: string[],
    /** Answer a partial fetch as BODY[1] instead of BODY[1]<0>, as some servers spell it. */
    private behaviour: { bareSection?: boolean } = {}
  ) {
    this.server = createServer(socket => this.serve(socket));
  }

  async listen(): Promise<number> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  close(): Promise<void> {
    return new Promise(resolve => this.server.close(() => resolve()));
  }

  verbs(): string[] {
    return this.received.map(command => command.line.split(' ').slice(1, 3).join(' '));
  }

  private serve(socket: Socket): void {
    socket.on('error', () => undefined);
    socket.write('* OK fake mail ready\r\n');
    let buffer = Buffer.alloc(0);
    let literal = -1;
    let line = '';
    let literals: string[] = [];
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (literal >= 0) {
          if (buffer.length < literal) return;
          literals.push(buffer.subarray(0, literal).toString('utf8'));
          buffer = buffer.subarray(literal);
          literal = -1;
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        const text = buffer.subarray(0, end).toString('utf8');
        buffer = buffer.subarray(end + 2);
        const announced = /\{(\d+)\}$/u.exec(text);
        if (announced) {
          line += text.slice(0, -announced[0].length) + LITERAL;
          literal = Number(announced[1]);
          socket.write('+ go ahead\r\n');
          continue;
        }
        const command = { line: line + text, literals };
        line = '';
        literals = [];
        this.received.push(command);
        this.answer(socket, command);
      }
    });
  }

  private selected: FakeMessage[] = [];

  private answer(socket: Socket, { line, literals }: ReceivedCommand): void {
    const [tag, verb, sub] = line.split(' ');
    if (verb === 'LOGIN') {
      const ok = !this.refuseLogin && line === `${tag} LOGIN "${USER}" "${PASSWORD}"`;
      socket.write(ok ? `${tag} OK logged in\r\n` : `${tag} NO [AUTHENTICATIONFAILED] bad\r\n`);
    } else if (verb === 'LIST') {
      socket.write(`${this.listLines.map(item => `${item}\r\n`).join('')}${tag} OK listed\r\n`);
    } else if (verb === 'EXAMINE') {
      const name = /^"((?:[^"\\]|\\.)*)"$/u.exec(line.slice(`${tag} EXAMINE `.length))?.[1]?.replace(/\\(.)/gu, '$1');
      const messages = name === undefined ? undefined : this.mailboxes[name];
      if (!messages) {
        socket.write(`${tag} NO [NONEXISTENT] no such mailbox\r\n`);
        return;
      }
      this.selected = messages;
      const uidNext = Math.max(0, ...messages.map(m => m.uid)) + 1;
      socket.write(
        `* ${messages.length} EXISTS\r\n* OK [UIDVALIDITY ${this.uidValidity}] ok (not "quoted\r\n` +
          `* OK [UIDNEXT ${uidNext}] predicted\r\n${tag} OK [READ-ONLY] done\r\n`
      );
    } else if (verb === 'UID' && sub === 'SEARCH') {
      const uids = this.search(line.split(' ').slice(3), literals);
      socket.write(`* SEARCH${uids.map(uid => ` ${uid}`).join('')}\r\n${tag} OK searched\r\n`);
    } else if (verb === 'UID' && sub === 'FETCH') {
      this.fetch(socket, line.split(' ')[3] ?? '', line.slice(line.indexOf('(')));
      socket.write(`${tag} OK fetched\r\n`);
    } else if (verb === 'LOGOUT') {
      socket.end(`* BYE\r\n${tag} OK bye\r\n`);
    } else {
      socket.write(`${tag} BAD not supported here\r\n`);
    }
  }

  private search(tokens: string[], literals: string[]): number[] {
    let matches = [...this.selected];
    let next = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === 'CHARSET') i++;
      else if (token === 'UID') {
        // n:* names the last message even when every UID is below n (RFC 3501 6.4.8).
        const low = Number((tokens[++i] ?? '').split(':')[0]);
        const above = matches.filter(m => m.uid >= low);
        matches = above.length ? above : matches.slice(-1);
      }
      else if (token === 'UNSEEN') matches = matches.filter(m => !m.flags.includes('\\Seen'));
      else if (token === 'SINCE') matches = matches.filter(m => m.day >= day(tokens[++i] ?? ''));
      else if (token === 'FROM' || token === 'SUBJECT') {
        i++;
        const text = (literals[next++] ?? '').toLowerCase();
        matches = matches.filter(m => (token === 'FROM' ? m.from : m.subject).toLowerCase().includes(text));
      }
    }
    return matches.map(m => m.uid);
  }

  private fetch(socket: Socket, set: string, items: string): void {
    const uids = new Set(set.split(',').map(Number));
    this.selected.forEach((message, index) => {
      if (!uids.has(message.uid)) return;
      const pieces: Buffer[] = [Buffer.from(`* ${index + 1} FETCH (UID ${message.uid}`)];
      if (items.includes('FLAGS')) pieces.push(Buffer.from(` FLAGS (${message.flags.join(' ')})`));
      if (items.includes('INTERNALDATE')) pieces.push(Buffer.from(' INTERNALDATE "22-Oct-2026 09:30:00 +0800"'));
      if (items.includes('RFC822.SIZE')) pieces.push(Buffer.from(` RFC822.SIZE ${message.size}`));
      if (items.includes('BODYSTRUCTURE')) pieces.push(Buffer.from(` BODYSTRUCTURE ${message.structure}`));
      for (const match of items.matchAll(/BODY\.PEEK\[([^\]]*)\](?:<0\.(\d+)>)?/gu)) {
        const section = match[1] ?? '';
        const whole = section.startsWith('HEADER') ? message.header : (message.parts[section] ?? Buffer.alloc(0));
        const bytes = match[2] ? whole.subarray(0, Number(match[2])) : whole;
        const name = match[2] && !this.behaviour.bareSection ? `BODY[${section}]<0>` : `BODY[${section}]`;
        pieces.push(Buffer.from(` ${name} {${bytes.length}}\r\n`), bytes);
      }
      pieces.push(Buffer.from(')\r\n'));
      socket.write(Buffer.concat(pieces));
    });
  }
}
