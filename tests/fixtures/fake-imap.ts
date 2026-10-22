import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

export const PASSWORD = 'app-pass "q\\';
export const BODY = '正文：本周例会改到周四\r\n第二行';

/** A scripted IMAP server over plain TCP (tests inject the socket): it logs every line it receives and answers by tag. */
export class FakeImap {
  received: string[] = [];
  private server: Server;
  constructor(private behaviour: { silent?: boolean; flood?: boolean; preauth?: boolean } = {}) {
    this.server = createServer(socket => this.serve(socket));
  }

  async listen(): Promise<number> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  close(): Promise<void> {
    return new Promise(resolve => this.server.close(() => resolve()));
  }

  private serve(socket: Socket): void {
    socket.on('error', () => undefined);
    socket.write(this.behaviour.preauth ? '* PREAUTH fake already logged in\r\n' : '* OK fake ready\r\n');
    let buffer = '';
    let literal = 0;
    let pending = '';
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (literal > 0) {
          const bytes = Buffer.from(buffer, 'utf8');
          if (bytes.length < literal) return;
          pending += bytes.subarray(0, literal).toString('utf8');
          buffer = bytes.subarray(literal).toString('utf8');
          literal = 0;
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        const line = pending + buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const announced = /\{(\d+)\}$/u.exec(line);
        if (announced) {
          pending = line.slice(0, -announced[0].length);
          literal = Number(announced[1]);
          socket.write('+ go ahead\r\n');
          continue;
        }
        pending = '';
        this.received.push(line);
        this.answer(socket, line);
      }
    });
  }

  private answer(socket: Socket, line: string): void {
    const [tag, verb] = line.split(' ');
    if (this.behaviour.silent) return;
    if (verb === 'LOGIN') {
      const ok = line === `${tag} LOGIN "me@example.com" "app-pass \\"q\\\\"` || line.endsWith('秘密');
      socket.write(ok ? `${tag} OK logged in\r\n` : `${tag} NO [AUTHENTICATIONFAILED] bad\r\n`);
    } else if (verb === 'FETCH') {
      if (this.behaviour.flood) socket.write(`* 1 FETCH (BODY[TEXT] {2000000}\r\n${'x'.repeat(2_000_000)})\r\n`);
      const body = Buffer.from(BODY, 'utf8');
      socket.write(`* 1 FETCH (BODY[TEXT] {${body.length}}\r\n${BODY})\r\n${tag} OK done\r\n`);
    } else if (verb === 'SEARCH') {
      socket.write(`* SEARCH 4 7\r\n${tag} OK done\r\n`);
    } else if (verb === 'LOGOUT') {
      socket.end(`* BYE\r\n${tag} OK bye\r\n`);
    } else {
      socket.write(`${tag} NO [NONEXISTENT] no such thing\r\n`);
    }
  }
}
