import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';

let dir: string;
let app: Application;
let botId: string;
let observed: { systemChars: number; toolsChars: number; toolCount: number }[];
let response: FauxResponseFactory;
const provider = () => fauxProvider({
  provider: 'sample-provider',
  models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
});
let model: ReturnType<typeof provider>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-metrics-'));
  model = provider();
  observed = [];
  response = async ({ messages }) => {
    const tools = getCurrentTools(messages);
    observed.push({
      toolCount: tools.length, systemChars: getCurrentSystemPrompt(messages).length, toolsChars: JSON.stringify(tools).length,
    });
    return fauxAssistantMessage(fauxText('内部答复'));
  };
  app = await openApplication({ dataDir: dir, delayMs: 1, testProviders: [model.provider] });
  botId = app.bots.create({ name: '财务小助理' }, 'bot').bot.botId;
});
afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

const prompt = '这是客户给我的秘密消息\n\n请确认。';
async function submit(key: string, id = botId) {
  model.appendResponses([response]);
  const task = app.tasks.send(id, prompt, key);
  await app.waitForTask(task.taskId);
  const row = app.store.db.prepare('SELECT usage FROM calls WHERE run_id=?').get(task.runId);
  const raw = String(row?.usage);
  for (const secret of ['内部答复', '秘密消息', '财务小助理', id, task.runId]) expect(raw).not.toContain(secret);
  return JSON.parse(raw);
}

test('records the actual provider input segments, cache counts and first visible text without the content', async () => {
  const first = await submit('one');
  expect(first.cacheRead).toBeGreaterThanOrEqual(0);
  expect(first.input).toBeGreaterThan(0);
  expect(first.context).toMatchObject({
    ...observed[0], v: 1, kind: 'chat', promptChars: prompt.length, historyChars: 2, continuation: false,
  });
  expect(first.context.stableChars).toBeGreaterThan(30);
  expect(first.context.backgroundChars).toBeGreaterThan(first.context.stableChars);
  expect(first.context.firstTextMs).toBeGreaterThanOrEqual(0);
  expect(first.context.elapsedMs).toBeGreaterThanOrEqual(first.context.firstTextMs);
  const next = await submit('two');
  expect(next.context.group).toBe(first.context.group);
  expect(next.context.historyChars).toBeGreaterThan(first.context.historyChars);
  expect(next.context.stableChars).toBe(first.context.stableChars);
  app.capabilities.update(botId, 0, { web: false });
  const restricted = await submit('three');
  expect(restricted.context.group).not.toBe(next.context.group);
  expect(restricted.context.toolCount).toBeLessThan(next.context.toolCount);
  const other = await submit('four', app.bots.create({ name: '第二助理' }, 'second').bot.botId);
  expect(other.context.group).not.toBe(first.context.group);
});

test('a failed stream has no first-text value and cannot look like an instant answer', async () => {
  response = async () => fauxAssistantMessage([], { stopReason: 'error', errorMessage: '内部答复' });
  const failure = await submit('fail');
  expect(failure.context).toMatchObject({ firstTextMs: null, kind: 'chat' });
});

