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
import type { Context } from '@earendil-works/pi-ai';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import { LOOP_REPEAT_LIMIT, LOOP_SIGNAL, REPEATED_REJECTION, type LoopSignal } from '../src/runtime/loop-guard.js';

// R1-08: repeated identical tool calls with an unchanged result are recorded, not blocked, so real counts can decide
// whether stopping them is worth it. The one case that is enforced (#72): the same call refused twice in a row is
// not run a third time.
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

function lastToolResult(context: Context): { text: string; isError: boolean } {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return { text: '', isError: false };
  return { text: last.content.map(part => (part.type === 'text' ? part.text : '')).join(''), isError: last.isError };
}

test('#72 the same hand-off refused twice is not run a third time: the model gets a tool error telling it to stop', async () => {
  const handle = fake();
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  app.bots.create({ name: '会议', purpose: '整理会议纪要' }, 'bot-meeting');
  const research = app.bots.create({ name: '研究', purpose: '核对风险' }, 'bot-research').bot;
  const prompt = '让财务助手算一下预算';
  const delegate = (id: string) => fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
    delegations: [{ botId: research.botId, objective: '算一下预算' }],
    instruction: prompt,
  }, { id }), { stopReason: 'toolUse' });
  const seen: { text: string; isError: boolean }[] = [];
  handle.appendResponses([
    delegate('r1'),
    async (context: Context) => { seen.push(lastToolResult(context)); return delegate('r2'); },
    async (context: Context) => { seen.push(lastToolResult(context)); return delegate('r3'); },
    async (context: Context) => { seen.push(lastToolResult(context)); return fauxAssistantMessage(fauxText('没有叫「财务助手」的助手。')); },
  ]);
  const task = app.tasks.send(main.botId, prompt, 'refused-loop');
  await app.waitForTask(task.taskId, WAIT_MS);
  expect(app.tasks.get(task.taskId).status).toBe('succeeded');
  expect(app.tasks.children(task.taskId)).toEqual([]);
  expect(seen).toHaveLength(3);
  for (const refused of seen.slice(0, 2)) {
    expect(refused.isError).toBe(false);
    expect(JSON.parse(refused.text)).toMatchObject({ results: [{ botId: research.botId, status: 'rejected' }] });
  }
  expect(seen[2].isError).toBe(true);
  expect(seen[2].text).toContain(REPEATED_REJECTION);
  const steps = app.tasks.steps(task.taskId).filter(step => step.toolName === 'delegate_to_bot');
  expect(steps.map(step => step.status)).toEqual(['succeeded', 'succeeded', 'failed']);
  const signals = app.store.list<LoopSignal>(LOOP_SIGNAL).filter(s => s.taskId === task.taskId);
  expect(signals).toEqual([expect.objectContaining({ tool: 'delegate_to_bot', repeats: LOOP_REPEAT_LIMIT, mode: 'blocked' })]);
});

test('two refusals with different arguments, or a refusal after a success, do not block the next call', async () => {
  const handle = fake();
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const research = app.bots.create({ name: '研究', purpose: '核对风险' }, 'bot-research').bot;
  const prompt = '让财务助手算一下预算';
  const delegate = (id: string, objective: string) => fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
    delegations: [{ botId: research.botId, objective }],
    instruction: prompt,
  }, { id }), { stopReason: 'toolUse' });
  const seen: { text: string; isError: boolean }[] = [];
  handle.appendResponses([
    delegate('v1', '算预算'),
    async (context: Context) => { seen.push(lastToolResult(context)); return delegate('v2', '算一下预算'); },
    async (context: Context) => { seen.push(lastToolResult(context)); return delegate('v3', '核对预算'); },
    async (context: Context) => { seen.push(lastToolResult(context)); return fauxAssistantMessage(fauxText('没有这个助手。')); },
  ]);
  const task = app.tasks.send(main.botId, prompt, 'varied-refusals');
  await app.waitForTask(task.taskId, WAIT_MS);
  expect(seen.map(result => result.isError)).toEqual([false, false, false]);
  expect(app.store.list<LoopSignal>(LOOP_SIGNAL).filter(s => s.taskId === task.taskId)).toEqual([]);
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
      recordToolCall(store, id.split(':')[0], { id, name: 'weather_forecast', arguments: args }, {
        content: [{ type: 'text', text: `上海 ${temperature}°C` }],
      });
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
