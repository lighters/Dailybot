import { afterEach, expect, test, vi } from 'vitest';

class FakeEventSource {
  static readonly OPEN = 1;
  static last: FakeEventSource | undefined;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener() {}
  close() {}
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test('the first subscription starts at the paired pre-snapshot cursor, never skipping later changes', async () => {
  vi.stubGlobal('EventSource', FakeEventSource);
  const { startEventsAfter, subscribeProductEvents } = await import('../web/src/events');
  const handlers = { onEvents: () => {}, onReset: () => {}, onConnection: () => {} };
  startEventsAfter(-1);
  startEventsAfter(12.5);
  startEventsAfter(735);
  startEventsAfter(890);
  const close = subscribeProductEvents(handlers);
  expect(FakeEventSource.last?.url).toBe('/api/events?after=735');
  startEventsAfter(940);
  close();
  const end = subscribeProductEvents(handlers);
  expect(FakeEventSource.last?.url).toBe('/api/events?after=735');
  end();
});

test('a panel that subscribes after the stream opened is told it is connected', async () => {
  vi.stubGlobal('EventSource', FakeEventSource);
  const { subscribeProductEvents } = await import('../web/src/events');
  const idle = { onEvents: () => {}, onReset: () => {} };
  const first = subscribeProductEvents({ ...idle, onConnection: () => {} });
  FakeEventSource.last?.open();
  const connections: boolean[] = [];
  const late = subscribeProductEvents({ ...idle, onConnection: connected => connections.push(connected) });
  expect(connections).toEqual([true]);
  late();
  first();
});
