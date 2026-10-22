import { connect as connectTcp } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorError } from '../src/connectors/framework/contract.js';
import { connectTls, withImapSession, type ImapTarget } from '../src/connectors/framework/imap.js';
import { BODY, FakeImap, PASSWORD } from './fixtures/fake-imap.js';

const SHORT_TIMEOUT_MS = 300;

let server: FakeImap | undefined;

type Behaviour = { silent?: boolean; flood?: boolean; preauth?: boolean };

async function open(behaviour?: Behaviour, extra: Partial<ImapTarget> = {}): Promise<ImapTarget> {
  server = new FakeImap(behaviour);
  const port = await server.listen();
  return {
    host: '127.0.0.1',
    port,
    user: 'me@example.com',
    password: PASSWORD,
    connect: ({ host, port: to }) => connectTcp(to, host),
    ...extra,
  };
}

async function failure(promise: Promise<unknown>): Promise<ConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error('expected a ConnectorError');
}

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('connector imap', () => {
  it('logs in for the plugin, returns untagged responses with literals intact, then logs out', async () => {
    const target = await open();
    const body = await withImapSession(target, async imap => {
      expect((await imap.command(['SEARCH ', 'CHARSET UTF-8 SUBJECT ', { literal: '周报' }])).toString()).toBe('* SEARCH 4 7\r\n');
      return imap.command(['FETCH 4 BODY.PEEK[TEXT]']);
    });
    expect(body.toString('utf8')).toContain(BODY);
    await vi.waitFor(() => expect(server?.received.at(-1)).toMatch(/LOGOUT$/u));
    expect(server?.received).toContainEqual(expect.stringMatching(/SEARCH CHARSET UTF-8 SUBJECT 周报$/u));
  });

  it('sends a non-ASCII password as a literal', async () => {
    const target = await open(undefined, { password: '秘密' });
    await withImapSession(target, async () => undefined);
    expect(server?.received[0]).toMatch(/LOGIN "me@example.com" 秘密$/u);
  });

  it('refuses a server that greets with PREAUTH, without sending the login', async () => {
    const error = await failure(withImapSession(await open({ preauth: true }), async () => undefined));
    expect(error.kind).toBe('unavailable');
    expect(error.message).toContain('预先认证');
    expect(server?.received.some(line => line.includes('LOGIN'))).toBe(false);
  });

  it('a refused login needs re-entry and never repeats the password', async () => {
    const error = await failure(withImapSession(await open(undefined, { password: 'wrong' }), async () => undefined));
    expect(error.kind).toBe('needs_reauth');
    expect(error.message).not.toContain('wrong');
  });

  it('refuses a line break before sending anything, and maps NO to a refusal', async () => {
    const target = await open();
    await withImapSession(target, async imap => {
      expect((await failure(imap.command(['SELECT "INBOX"\r\nD9 DELETE "INBOX"']))).kind).toBe('invalid');
      expect((await failure(imap.command(['SELECT "Missing"']))).kind).toBe('invalid');
    });
    expect(server?.received.some(line => line.includes('DELETE'))).toBe(false);
  });

  it('a server that stops answering or floods the reply is unavailable', async () => {
    const silent = await open({ silent: true }, { timeoutMs: SHORT_TIMEOUT_MS });
    expect((await failure(withImapSession(silent, async () => undefined))).kind).toBe('unavailable');
    await server?.close();
    const flood = await open({ flood: true });
    expect((await failure(withImapSession(flood, imap => imap.command(['FETCH 1 BODY[TEXT]'])))).kind).toBe('unavailable');
  });

  it('a cancelled call stops waiting for the server at once', async () => {
    const controller = new AbortController();
    const silent = await open({ silent: true }, { signal: controller.signal });
    const started = Date.now();
    const running = failure(withImapSession(silent, async () => undefined));
    setTimeout(() => controller.abort(), 50);
    expect((await running).kind).toBe('unavailable');
    // Well before the 15 s command timeout.
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('the real connector insists on TLS: a plain-text server is unavailable', async () => {
    const target = await open(undefined, { connect: connectTls, timeoutMs: SHORT_TIMEOUT_MS });
    expect((await failure(withImapSession(target, async () => undefined))).kind).toBe('unavailable');
  });
});
