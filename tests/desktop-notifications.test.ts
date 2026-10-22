import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ackBody,
  deliverRound,
  nextStep,
  openChatScript,
  startNotifications,
  type ClaimItem,
  type Delivery,
  type Notifier,
} from '../desktop/electron/src/notifications';

const PORT = 4317;
const item = (over: Partial<ClaimItem> = {}): ClaimItem => ({
  id: 'routine:t1',
  ids: ['routine:t1'],
  title: 'Dailybot',
  body: '该下班了',
  botId: 'b1',
  ...over,
});

interface Call {
  method: string;
  path: string;
  body: string;
}

/** A fetch stand-in for the host: answers by path and records every request. */
function fakeHost(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const impl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    calls.push({ method: init?.method ?? 'GET', path, body: String(init?.body ?? '') });
    const answer = answers[path];
    if (!answer) return new Response('', { status: 404 });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
  return { calls, impl };
}

function notifier(delivery: Delivery) {
  const shown: ClaimItem[] = [];
  const impl: Notifier = {
    async show(shownItem) {
      shown.push(shownItem);
      return delivery;
    },
  };
  return { shown, impl };
}

const noClick = () => undefined;

describe('nextStep', () => {
  it('waits when nothing is pending or the build cannot show notifications', () => {
    expect(nextStep(0, 'unknown')).toBe('wait');
    expect(nextStep(3, 'unsupported')).toBe('wait');
  });

  it('delivers when something is pending and the system decides the permission', () => {
    expect(nextStep(2, 'unknown')).toBe('deliver');
  });
});

describe('ackBody', () => {
  it('says what the system did', () => {
    expect(ackBody(item(), 'sent')).toBe('{"ids":["routine:t1"],"result":"sent"}');
    expect(ackBody(item({ ids: ['a', 'b'] }), 'failed')).toBe('{"ids":["a","b"],"result":"failed","reason":"system-error"}');
  });
});

describe('openChatScript', () => {
  it('opens the chat through the page hash', () => {
    expect(openChatScript('b1')).toBe(`location.hash = '#open/' + encodeURIComponent("b1")`);
  });

  it('keeps a crafted id a string literal and refuses an empty id', () => {
    expect(openChatScript(`x');alert(1);('`)).toBe(`location.hash = '#open/' + encodeURIComponent("x');alert(1);('")`);
    expect(openChatScript('')).toBeNull();
  });
});

describe('deliverRound', () => {
  it('claims nothing when nothing is pending', async () => {
    const host = fakeHost({ '/api/notifications/client': { body: { pending: 0 } } });
    const system = notifier('sent');
    await deliverRound(PORT, 'unknown', system.impl, noClick, host.impl);
    expect(host.calls.map(call => call.path)).toEqual(['/api/notifications/client']);
    expect(host.calls[0]).toMatchObject({ method: 'PUT', body: '{"permission":"unknown"}' });
  });

  it('claims nothing when the build is unsupported', async () => {
    const host = fakeHost({ '/api/notifications/client': { body: { pending: 2 } } });
    await deliverRound(PORT, 'unsupported', notifier('sent').impl, noClick, host.impl);
    expect(host.calls.map(call => call.path)).toEqual(['/api/notifications/client']);
  });

  it('claims first and then acknowledges sent under the unknown permission', async () => {
    const host = fakeHost({
      '/api/notifications/client': { body: { pending: 1 } },
      '/api/notifications/claim': { body: { items: [item()] } },
      '/api/notifications/ack': { body: {} },
    });
    const system = notifier('sent');
    await deliverRound(PORT, 'unknown', system.impl, noClick, host.impl);
    expect(host.calls.map(call => `${call.method} ${call.path}`)).toEqual([
      'PUT /api/notifications/client',
      'POST /api/notifications/claim',
      'POST /api/notifications/ack',
    ]);
    expect(host.calls[1].body).toBe('{}');
    expect(host.calls[2].body).toBe('{"ids":["routine:t1"],"result":"sent"}');
    expect(system.shown).toHaveLength(1);
  });

  it('acknowledges a system failure as system-error', async () => {
    const host = fakeHost({
      '/api/notifications/client': { body: { pending: 1 } },
      '/api/notifications/claim': { body: { items: [item()] } },
      '/api/notifications/ack': { body: {} },
    });
    await deliverRound(PORT, 'unknown', notifier('failed').impl, noClick, host.impl);
    expect(host.calls[2].body).toBe('{"ids":["routine:t1"],"result":"failed","reason":"system-error"}');
  });

  it('sends no acknowledgement when the system never answered', async () => {
    const host = fakeHost({
      '/api/notifications/client': { body: { pending: 1 } },
      '/api/notifications/claim': { body: { items: [item()] } },
      '/api/notifications/ack': { body: {} },
    });
    await deliverRound(PORT, 'unknown', notifier('noAnswer').impl, noClick, host.impl);
    expect(host.calls.map(call => call.path)).toEqual(['/api/notifications/client', '/api/notifications/claim']);
  });

  it('reads single results and summaries, with a missing botId as null', async () => {
    const host = fakeHost({
      '/api/notifications/client': { body: { pending: 3 } },
      '/api/notifications/claim': {
        body: {
          items: [
            { id: 'a', ids: ['a'], title: 'Dailybot', body: 'one', botId: 'b1' },
            { id: 'group', ids: ['x', 'y'], title: 'Dailybot', body: '有 2 条计划结果' },
          ],
        },
      },
      '/api/notifications/ack': { body: {} },
    });
    const system = notifier('sent');
    await deliverRound(PORT, 'unknown', system.impl, noClick, host.impl);
    expect(system.shown.map(shown => shown.botId)).toEqual(['b1', null]);
    expect(system.shown[1].ids).toEqual(['x', 'y']);
    expect(host.calls.filter(call => call.path === '/api/notifications/ack')).toHaveLength(2);
  });

  it('hands the click callback to the notifier', async () => {
    const host = fakeHost({
      '/api/notifications/client': { body: { pending: 1 } },
      '/api/notifications/claim': { body: { items: [item()] } },
      '/api/notifications/ack': { body: {} },
    });
    const clicks: (string | null)[] = [];
    const impl: Notifier = {
      async show(_item, onClick) {
        onClick('b1');
        return 'sent';
      },
    };
    await deliverRound(PORT, 'unknown', impl, botId => clicks.push(botId), host.impl);
    expect(clicks).toEqual(['b1']);
  });

  it('ignores a malformed report or claim body', async () => {
    const badReport = fakeHost({ '/api/notifications/client': { body: { pending: 'many' } } });
    await deliverRound(PORT, 'unknown', notifier('sent').impl, noClick, badReport.impl);
    expect(badReport.calls).toHaveLength(1);

    const badClaim = fakeHost({
      '/api/notifications/client': { body: { pending: 1 } },
      '/api/notifications/claim': { body: { items: [{ id: 'a' }] } },
    });
    const system = notifier('sent');
    await deliverRound(PORT, 'unknown', system.impl, noClick, badClaim.impl);
    expect(system.shown).toEqual([]);
    expect(badClaim.calls.map(call => call.path)).toEqual(['/api/notifications/client', '/api/notifications/claim']);
  });

  it('treats a non-200 answer as no answer', async () => {
    const host = fakeHost({ '/api/notifications/client': { status: 403, body: { pending: 5 } } });
    const system = notifier('sent');
    await deliverRound(PORT, 'unknown', system.impl, noClick, host.impl);
    expect(host.calls).toHaveLength(1);
    expect(system.shown).toEqual([]);
  });

  it('treats a refused connection as no answer', async () => {
    const refusing: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(deliverRound(PORT, 'unknown', notifier('sent').impl, noClick, refusing)).resolves.toBeUndefined();
  });
});

describe('requests to a real server', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  it('carry the client origin and a JSON content type', async () => {
    const seen: IncomingHttpHeaders[] = [];
    server = createServer((request, response) => {
      seen.push(request.headers);
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end('{"pending":0}');
    });
    await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await deliverRound(port, 'unknown', notifier('sent').impl, noClick);
    expect(seen).toHaveLength(1);
    expect(seen[0].origin).toBe(`http://127.0.0.1:${port}`);
    expect(seen[0]['content-type']).toBe('application/json');
  });
});

describe('startNotifications', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  it('keeps polling after a round whose probe or notifier rejected', async () => {
    const acks: string[] = [];
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on('end', () => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/api/notifications/client') response.end('{"pending":1}');
        else if (request.url === '/api/notifications/claim') response.end(JSON.stringify({ items: [item()] }));
        else {
          acks.push(body);
          response.end('{}');
        }
      });
    });
    await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    let probes = 0;
    let shows = 0;
    let sleeps = 0;
    let finish: () => void = () => undefined;
    const finished = new Promise<void>(resolve => {
      finish = resolve;
    });
    const logs: string[] = [];
    startNotifications(port, 'ours', {
      permission: 'unknown',
      notifier: {
        async show() {
          shows += 1;
          if (shows === 1) throw new Error('the system refused');
          return 'sent';
        },
      },
      onClick: noClick,
      async probe() {
        probes += 1;
        if (probes === 1) throw new Error('probe failed');
        return { ok: true, version: 'dev', activeTasks: 0, instance: 'ours' };
      },
      log: line => logs.push(line),
      sleep() {
        sleeps += 1;
        if (sleeps < 3) return Promise.resolve();
        finish();
        return new Promise<void>(() => undefined);
      },
    });
    await finished;
    expect(probes).toBe(3);
    expect(shows).toBe(2);
    expect(acks).toEqual([JSON.stringify({ ids: ['routine:t1'], result: 'sent' })]);
    const roundFailed = 'a notification round stopped with an unexpected error';
    expect(logs).toEqual([roundFailed, roundFailed]);
  });
});
