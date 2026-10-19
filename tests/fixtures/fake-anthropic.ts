import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRequest {
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

export type FakeScript =
  | { kind: 'sse'; events?: string[] }
  | { kind: 'json'; body: Record<string, unknown> }
  | { kind: 'status'; status: number; body?: string }
  | { kind: 'hang' };

export function sseEvent(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

export const DEFAULT_INPUT_TOKENS = 11;
export const DEFAULT_OUTPUT_TOKENS = 7;

export const DEFAULT_EVENTS: readonly string[] = [
  sseEvent('message_start', { message: { id: 'msg_1', usage: { input_tokens: DEFAULT_INPUT_TOKENS, output_tokens: 1 } } }),
  sseEvent('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hi' } }),
  sseEvent('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: DEFAULT_OUTPUT_TOKENS } }),
  sseEvent('message_stop', {}),
];

export interface FakeAnthropic {
  url: string;
  requests: FakeRequest[];
  /** Queue the behaviour of the next request; unscripted requests get the default SSE stream. */
  script(next: FakeScript): void;
  /** Resolves once the nth upstream response (1-based) has been closed, whoever closed it. */
  whenClosed(count: number): Promise<void>;
  close(): Promise<void>;
}

export async function startFakeAnthropic(): Promise<FakeAnthropic> {
  const requests: FakeRequest[] = [];
  const scripts: FakeScript[] = [];
  const hanging = new Set<ServerResponse>();
  const closings: { count: number; resolve: () => void }[] = [];
  let closed = 0;

  function respond(res: ServerResponse, script: FakeScript) {
    if (script.kind === 'status') {
      res.writeHead(script.status, { 'content-type': 'application/json' });
      res.end(script.body ?? JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'upstream' } }));
      return;
    }
    if (script.kind === 'json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(script.body));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (script.kind === 'hang') {
      hanging.add(res);
      res.write(DEFAULT_EVENTS[0]);
      return;
    }
    for (const event of script.events ?? DEFAULT_EVENTS) res.write(event);
    res.end();
  }

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    res.on('close', () => {
      hanging.delete(res);
      closed += 1;
      for (const entry of closings.filter(item => item.count <= closed)) {
        closings.splice(closings.indexOf(entry), 1);
        entry.resolve();
      }
    });
    req.on('end', () => {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed)) : {};
      requests.push({ path: req.url ?? '', headers: req.headers, body });
      respond(res, scripts.shift() ?? { kind: 'sse' });
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake upstream did not bind');
  return {
    url: `http://127.0.0.1:${(address as AddressInfo).port}`,
    requests,
    script: next => void scripts.push(next),
    whenClosed: count => (closed >= count ? Promise.resolve() : new Promise(resolve => closings.push({ count, resolve }))),
    async close() {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
