import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import { LOOP_REPEAT_LIMIT, LOOP_SIGNAL, type LoopSignal } from '../src/runtime/loop-guard.js';

// R1-08, shadow stage: repeated identical tool calls with an unchanged result are recorded, never blocked, so real
// counts can decide whether stopping them is worth it.
const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-loop-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-loop',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

const search = (query: string, id: string) =>
  fauxAssistantMessage(fauxToolCall('library_search', { query }, { id }), { stopReason: 'toolUse' });

async function run(handle: FauxProviderHandle, prompt: string) {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const task = app.tasks.send(main.botId, prompt, 'loop-1');
  await app.waitForTask(task.taskId, WAIT_MS);
  return app.tasks.get(task.taskId);
}

test('the same call with the same result three times in a row is recorded once, and the run is not stopped', async () => {
  const handle = fake();
  handle.appendResponses([
    search('季度目标', 'l1'), search('季度目标', 'l2'), search('季度目标', 'l3'), search('季度目标', 'l4'),
    fauxAssistantMessage(fauxText('资料里没有季度目标。')),
  ]);
  const task = await run(handle, '资料里的季度目标是什么');
  expect(task.status).toBe('succeeded');
  expect(app!.tasks.steps(task.taskId)).toHaveLength(4);
  const signals = app!.store.list<LoopSignal>(LOOP_SIGNAL).filter(s => s.taskId === task.taskId);
  expect(signals).toHaveLength(1);
  expect(signals[0]).toMatchObject({ taskId: task.taskId, tool: 'library_search', repeats: LOOP_REPEAT_LIMIT + 1, mode: 'shadow' });
});

test('different arguments are not a loop', async () => {
  const handle = fake();
  handle.appendResponses([
    search('目标', 'd1'), search('季度目标', 'd2'), search('年度目标', 'd3'),
    fauxAssistantMessage(fauxText('没有找到。')),
  ]);
  const task = await run(handle, '找一下目标');
  expect(app!.store.list<LoopSignal>(LOOP_SIGNAL).filter(s => s.taskId === task.taskId)).toHaveLength(0);
});

test('a changing result is progress, not a loop; reordered argument keys are the same call; a replay is not a repeat', async () => {
  const { ProductStore } = await import('../src/storage/product-store.js');
  const { recordToolCall } = await import('../src/runtime/loop-guard.js');
  const store = new ProductStore(join(dir, 'unit.sqlite'));
  try {
    const signals = (taskId: string) => store.list<LoopSignal>(LOOP_SIGNAL).filter(s => s.taskId === taskId);
    const weather = (id: string, args: Record<string, unknown>, temperature: number) =>
      recordToolCall(store, id.split(':')[0], { id, name: 'weather_forecast', arguments: args }, [
        { type: 'text', text: `上海 ${temperature}°C` },
      ]);
    for (const [i, t] of [20, 21, 22, 23].entries()) weather(`changing:${i}`, { location: '上海', days: 1 }, t);
    expect(signals('changing')).toHaveLength(0);

    weather('reordered:1', { location: '上海', days: 1 }, 20);
    weather('reordered:2', { days: 1, location: '上海' }, 20);
    weather('reordered:3', { location: '上海', days: 1 }, 20);
    expect(signals('reordered')).toHaveLength(1);

    // Pi replays a call whose result was not saved before a crash: the same call id is the same call.
    weather('replayed:1', { location: '上海', days: 1 }, 20);
    weather('replayed:2', { location: '上海', days: 1 }, 20);
    weather('replayed:2', { location: '上海', days: 1 }, 20);
    expect(signals('replayed')).toHaveLength(0);
  } finally {
    store.close();
  }
});
