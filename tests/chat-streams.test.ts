import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ProductEvent } from '../src/contracts/events';
import { ChatStreams } from '../web/src/chat-streams';

const running = { taskId: 'a', status: 'running' } as const;
const saved: ProductEvent = {
  seq: 1, type: 'task.updated', botId: 'bot', taskId: 'a', data: { status: 'succeeded' }, createdAt: '2026-01-01T00:00:00Z',
};
const reply: ProductEvent = { ...saved, seq: 2, type: 'message.created', data: { role: 'assistant' } };
const recalled: ProductEvent = { ...saved, seq: 3, type: 'message.recalled', data: { messageId: 'm' } };

function preview() {
  let text: Record<string, string> = {};
  const stream = new ChatStreams(value => { text = value; });
  stream.delta({ taskId: 'a', text: '流式正文' });
  stream.showing([running]);
  return { stream, read: () => text.a };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test('only the visible conversation publishes deltas, including the latest buffered text after switching', () => {
  const show = vi.fn();
  const stream = new ChatStreams(show);
  stream.showing([running]);
  for (let i = 0; i < 20; i++) stream.delta({ taskId: 'b', text: '后台进展' + i });
  expect(show).not.toHaveBeenCalled();
  stream.delta({ taskId: 'a', text: '当前进展' });
  stream.delta({ taskId: 'a', text: '当前进展' });
  stream.showing([running]);
  expect(show.mock.calls).toEqual([[{ a: '当前进展' }]]);
  stream.showing([{ ...running, taskId: 'b' }]);
  expect(show).toHaveBeenLastCalledWith({ b: '后台进展19' });
  stream.events([saved, reply], 'other-bot');
  expect(show).toHaveBeenCalledTimes(2);
  stream.showing([running]);
  expect(show).toHaveBeenLastCalledWith({});
});

test('a disconnect or recall discards text buffered before the first chat snapshot', () => {
  for (const clear of [
    (stream: ChatStreams) => { stream.connection(false); stream.connection(true); },
    (stream: ChatStreams) => stream.events([recalled], 'bot'),
    (stream: ChatStreams) => stream.reset(),
  ]) {
    const show = vi.fn();
    const stream = new ChatStreams(show);
    stream.delta({ taskId: 'a', text: '过期进展' });
    clear(stream);
    stream.showing([running]);
    expect(show).not.toHaveBeenCalled();
  }
});

test('keeps the preview until chat catches up, ignoring stale deltas and older running reads', () => {
  const { stream, read } = preview();
  stream.events([saved, reply], 'bot');
  stream.showing([running]);
  stream.events([saved], 'bot');
  stream.delta({ taskId: 'a', text: '过期片段' });
  expect(read()).toBe('流式正文');
  stream.showing([{ ...running, status: 'succeeded' }]);
  stream.delta({ taskId: 'a', text: '过期片段' });
  expect(read()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

test('only a successful run with its own saved assistant message may keep a preview', () => {
  for (const events of [
    [saved], [saved, { ...reply, taskId: 'b' }], [saved, { ...reply, data: { role: 'user' } }],
    [{ ...saved, data: { status: 'failed' } }, reply], [{ ...saved, data: { status: 'cancelled' } }], [recalled],
  ]) {
    const { stream, read } = preview();
    stream.events(events, 'bot');
    stream.delta({ taskId: 'a', text: '过期片段' });
    expect(read()).toBeUndefined();
  }
  expect(vi.getTimerCount()).toBe(0);
});

test('a recall, another visit, a stream reset, or a failed or stalled chat read ends the handoff', () => {
  for (const end of [
    (stream: ChatStreams) => stream.events([recalled], 'bot'),
    (stream: ChatStreams) => stream.showing([{ ...running, taskId: 'b' }]),
    (stream: ChatStreams) => stream.reset(),
    (stream: ChatStreams) => stream.discardWaiting(),
    () => vi.runAllTimers(),
  ]) {
    const { stream, read } = preview();
    stream.events([saved, reply], 'bot');
    expect(read()).toBe('流式正文');
    end(stream);
    expect(read()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  }
});

test('a disconnected stream clears old text and accepts only live text after reconnect', () => {
  const { stream, read } = preview();
  stream.connection(false);
  stream.delta({ taskId: 'a', text: '过期片段' });
  expect(read()).toBeUndefined();
  stream.connection(true);
  stream.delta({ taskId: 'a', text: '恢复的正文' });
  expect(read()).toBe('恢复的正文');
  stream.events([saved, reply], 'other-bot');
  expect(read()).toBeUndefined();
});

test('a recall before the initial chat snapshot cannot be undone by an earlier read or a late delta', () => {
  let text: Record<string, string> = {};
  const stream = new ChatStreams(value => { text = value; });
  stream.events([recalled], 'bot');
  stream.showing([running]);
  stream.delta({ taskId: 'a', text: '已撤回' });
  expect(text).toEqual({});
});

test('when a final read fails only the completed stream is retired', () => {
  let text: Record<string, string> = {};
  const stream = new ChatStreams(value => { text = value; });
  stream.showing([running, { ...running, taskId: 'b' }]);
  stream.delta({ taskId: 'a', text: '上一条' });
  stream.delta({ taskId: 'b', text: '另一条' });
  stream.events([saved, reply], 'bot');
  stream.discardWaiting();
  expect(text).toEqual({ b: '另一条' });
  stream.showing([{ ...running, taskId: 'b', cancellationPending: true }]);
  expect(text).toEqual({});
});
