import { createElement, type EffectCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ProductEvent } from '../src/contracts/events.js';
import { App } from '../web/src/App';
import { api } from '../web/src/api';
import { REFRESH_COALESCE_MS, subscribeProductEvents } from '../web/src/events';

// SSR keeps real hooks and components; collect mount effects so their API/event wiring can run without a DOM renderer.
const mount = vi.hoisted(() => ({ effects: [] as EffectCallback[] }));
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useEffect: (effect: EffectCallback) => { mount.effects.push(effect); } };
});
vi.mock('../web/src/api', async importOriginal => ({
  ...await importOriginal<typeof import('../web/src/api')>(),
  api: vi.fn(),
}));
vi.mock('../web/src/events', async importOriginal => ({
  ...await importOriginal<typeof import('../web/src/events')>(),
  subscribeProductEvents: vi.fn(() => () => {}),
}));

let cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  mount.effects = [];
  const storage = new Map([['dailybot.selected', 'selected-bot']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('location', { hash: '', pathname: '/', search: '' });
  vi.stubGlobal('window', {
    setInterval, clearInterval, addEventListener: () => {}, removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  vi.stubGlobal('document', {
    hidden: false,
    documentElement: { dataset: {}, style: { setProperty: () => {}, removeProperty: () => {} } },
  });
  vi.mocked(api).mockImplementation(async path => {
    if (path === '/api/bots') return { bots: [{ botId: 'selected-bot', isMain: true }] };
    if (path === '/api/groups') return { groups: [] };
    if (path === '/api/goals') return { goals: [] };
    if (path === '/api/pending') return { items: [] };
    if (path.endsWith('/details')) return { library: [] };
    if (path.endsWith('/attachments')) return { attachments: [] };
    return {};
  });
  renderToStaticMarkup(createElement(App));
  cleanups = mount.effects.map(effect => effect()).filter((cleanup): cleanup is () => void => typeof cleanup === 'function');
});

afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const goalReads = () => vi.mocked(api).mock.calls.filter(([path]) => path === '/api/goals').length;
const handlers = () => {
  const registered = vi.mocked(subscribeProductEvents).mock.calls.at(-1)?.[0];
  expect(registered).toBeDefined();
  return registered!;
};

test('mount, event-stream reset and disconnected polling reload goals without opening their panel', async () => {
  await vi.advanceTimersByTimeAsync(0);
  expect(goalReads()).toBe(1);
  handlers().onReset();
  await vi.advanceTimersByTimeAsync(0);
  expect(goalReads()).toBe(2);
  handlers().onConnection(false);
  await vi.advanceTimersByTimeAsync(800);
  expect(goalReads()).toBe(3);
});

test.each([
  ['selected-bot', false], ['other-bot', false], ['selected-bot', true], ['other-bot', true],
] as const)(
  'goal changes from another client reload goals for %s (mixed chat batch: %s)', async (botId, mixed) => {
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(api).mockClear();
    const event: ProductEvent = {
      seq: 1, type: 'goal.updated', botId, data: { goalId: 'goal', revision: 2 }, createdAt: new Date().toISOString(),
    };
    const events = [event];
    if (mixed) events.push({ ...event, seq: 2, type: 'message.created', botId: 'selected-bot' });
    handlers().onEvents(events);
    await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
    expect(goalReads()).toBe(1);
  },
);
