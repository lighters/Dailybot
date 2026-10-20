import { afterEach, expect, test, vi } from 'vitest';

class FakeEventSource {
  static readonly OPEN = 1;
  static last: FakeEventSource | undefined;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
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
