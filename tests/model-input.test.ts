import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';

let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-model-input-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function userText(message: { role: string; content: unknown }): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content
    .map(part => (typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : ''))
    .join('');
}

test('the current user message comes last in the model input, after the earlier conversation', async () => {
  const handle = fauxProvider({
    provider: 'fake-input',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  const inputs: string[] = [];
  const capture: FauxResponseFactory = async context => {
    const users = context.messages.filter(m => m.role === 'user');
    inputs.push(userText(users.at(-1)!));
    return fauxAssistantMessage(fauxText('上海后天多云。'));
  };
  handle.appendResponses([capture, capture]);
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const daily = app.bots.list().find(bot => bot.isMain)!;
  const first = app.tasks.send(daily.botId, '后天上海的天气怎么样', 'input-1');
  await app.waitForTask(first.taskId, 10_000);
  const second = app.tasks.send(daily.botId, '你是谁', 'input-2');
  await app.waitForTask(second.taskId, 10_000);

  expect(inputs).toHaveLength(2);
  const input = inputs[1];
  // The earlier question is still available as background…
  expect(input).toContain('后天上海的天气怎么样');
  // …but the request to answer is the last thing the model reads.
  expect(input.trimEnd().endsWith('你是谁')).toBe(true);
  expect(input.lastIndexOf('你是谁')).toBeGreaterThan(input.lastIndexOf('后天上海的天气怎么样'));
});

test('the model input leaves out internal task bookkeeping', async () => {
  const handle = fauxProvider({
    provider: 'fake-input-fields',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  const inputs: string[] = [];
  const capture: FauxResponseFactory = async context => {
    inputs.push(userText(context.messages.filter(m => m.role === 'user').at(-1)!));
    return fauxAssistantMessage(fauxText('好的'));
  };
  handle.appendResponses([capture]);
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const daily = app.bots.list().find(bot => bot.isMain)!;
  const task = app.tasks.send(daily.botId, '你好', 'fields-1');
  await app.waitForTask(task.taskId, 10_000);

  const background = JSON.parse(inputs[0].split('\n\n', 1)[0]) as Record<string, unknown>;
  for (const field of ['maxRequests', 'delayMs', 'phase', 'status', 'modelRoute', 'prompt']) {
    expect(Object.keys(background)).not.toContain(field);
  }
  expect(Array.isArray(background.history)).toBe(true);
});
