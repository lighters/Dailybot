import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { coalesced, REFRESH_COALESCE_MS } from '../web/src/events';

// One chat message made the client reload everything 11 times in 6 seconds, one reload per event batch.
beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('a burst of events shares one reload, and an event during a reload causes exactly one more', async () => {
  let runs = 0;
  let finish: () => void = () => {};
  const reload = coalesced(() => {
    runs++;
    return new Promise<void>(resolve => {
      finish = resolve;
    });
  });
  reload();
  reload();
  reload();
  expect(runs).toBe(0);
  await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
  expect(runs).toBe(1);
  // Events while the reload is still running are not lost, and many of them make one more reload, not many.
  reload();
  reload();
  await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS * 4);
  expect(runs).toBe(1);
  finish();
  await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
  expect(runs).toBe(2);
  finish();
  await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS * 4);
  expect(runs).toBe(2);
});

test('a failing reload does not stop later reloads', async () => {
  let runs = 0;
  const reload = coalesced(async () => {
    runs++;
    throw new Error('offline');
  });
  reload();
  await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
  reload();
  await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
  expect(runs).toBe(2);
});
