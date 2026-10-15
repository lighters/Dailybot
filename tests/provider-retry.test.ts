import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessageEventStream, normalizeContext, type AssistantMessage, type AssistantMessageEvent, type Provider } from '@earendil-works/pi-ai';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { ProductStore } from '../src/storage/product-store.js';
import { RequestBudget } from '../src/runtime/budget.js';
import { updateBudgetSettings } from '../src/models/budget-settings.js';
const fixtures: { store: ProductStore; dir: string }[] = [];
afterEach(() => { for (const { store, dir } of fixtures.splice(0)) { store.close(); rmSync(dir, { recursive: true, force: true }); } });
const base = openaiProvider(); const model = base.getModels().find(m => m.id === 'gpt-6.1-sol')!;
function message(errorMessage?: string): AssistantMessage {
  return { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: errorMessage ? 'error' : 'stop', errorMessage,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
const failed = (text = 'Connection error.'): AssistantMessageEvent => ({ type: 'error', reason: 'error', error: message(text) });
const done = (): AssistantMessageEvent => ({ type: 'done', reason: 'stop', message: message() });
async function exercise(sequences: AssistantMessageEvent[][], options: { cap?: number; perTask?: number; controller?: AbortController; abortOnError?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-retry-')), store = new ProductStore(join(dir, 'product.sqlite')); fixtures.push({ dir, store });
  store.put('task', 'run', { status: 'running', maxRequests: options.perTask ?? 12 });
  updateBudgetSettings(store, { dailyLiveRequests: options.cap ?? 100, perTaskRequests: 12 });
  let invoked = 0; const sdkRetries: (number | undefined)[] = [];
  const provider: Provider = { ...base, streamSimple: (_model, _context, streamOptions) => {
    sdkRetries.push(streamOptions?.maxRetries);
    const stream = createAssistantMessageEventStream(), events = sequences[invoked++];
    for (const event of events) { if (options.abortOnError && event.type === 'error') options.controller!.abort(); stream.push(event); }
    return stream;
  } };
  const wrapped = new RequestBudget(store).wrap(provider, () => {});
  const result: AssistantMessageEvent[] = [];
  for await (const event of wrapped.streamSimple(model, normalizeContext({ messages: [{ role: 'user', content: JSON.stringify({ runId: 'run' }), timestamp: Date.now() }] }), { signal: options.controller?.signal, maxRetries: 10 })) result.push(event);
  return { store, result, invoked, sdkRetries };
}
test('retries exactly once before streaming and reserves/counts each SDK attempt separately', async () => {
  const value = await exercise([[failed()], [{ type: 'start', partial: message() }, done()]]);
  expect(value.invoked).toBe(2); expect(value.sdkRetries).toEqual([0, 0]); expect(value.result.map(e => e.type)).toEqual(['start', 'done']);
  expect(value.store.liveCalls()).toBe(2);
  expect(value.store.db.prepare('SELECT status FROM calls ORDER BY rowid').all()).toEqual([{ status: 'error' }, { status: 'done' }]);
});
test('second connection failure is final and does not trigger a third attempt', async () => {
  const value = await exercise([[failed()], [failed()]]);
  expect(value.invoked).toBe(2); expect(value.store.liveCalls()).toBe(2); expect(value.result).toHaveLength(1);
  expect(value.result[0].type).toBe('error');
});
test('any start or partial event prevents retry, as do unrelated upstream errors', async () => {
  for (const initial of [{ type: 'start', partial: message() }, { type: 'text_delta', contentIndex: 0, delta: 'partial', partial: message() }] satisfies AssistantMessageEvent[]) {
    const value = await exercise([[initial, failed()]]); expect(value.invoked).toBe(1); expect(value.store.liveCalls()).toBe(1); expect(value.result.map(e => e.type)).toEqual([initial.type, 'error']);
  }
  const other = await exercise([[failed('Rate limit exceeded')]]); expect(other.invoked).toBe(1);
});
test('daily or per-task exhaustion prevents a second upstream call and emits the budget error', async () => {
  for (const limits of [{ cap: 1 }, { perTask: 1 }]) {
    const value = await exercise([[failed()]], limits); expect(value.invoked).toBe(1); expect(value.store.liveCalls()).toBe(1);
    const terminal = value.result[0]; expect(terminal.type).toBe('error'); if (terminal.type === 'error') expect(terminal.error.errorMessage).toMatch(/上限|预算/);
  }
});
test('cancellation on failed attempt prevents retry; pre-aborted request reserves nothing', async () => {
  const controller = new AbortController();
  const aborted = await exercise([[failed()]], { controller, abortOnError: true }); expect(aborted.invoked).toBe(1); expect(aborted.store.liveCalls()).toBe(1);
  const before = new AbortController(); before.abort();
  const untouched = await exercise([], { controller: before }); expect(untouched.invoked).toBe(0); expect(untouched.store.liveCalls()).toBe(0);
});
