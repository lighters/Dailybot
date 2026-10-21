import { expect, test } from 'vitest';
import { visibleReplyText } from '../src/runtime/reply-text.js';

test('reasoning wrapped in think tags is not shown', () => {
  expect(visibleReplyText('<think>先分析参数</think>好的，已生成确认卡。')).toBe('好的，已生成确认卡。');
});

test('an orphaned closing tag hides the reasoning before it', () => {
  const leaked = '点确认后我会记住’，不要说已经记住。instruction 被拒绝，再试一次</think>\n\n请点下方确认。';
  expect(visibleReplyText(leaked)).toBe('请点下方确认。');
});

test('an unfinished think block shows nothing until it closes', () => {
  expect(visibleReplyText('前言<think>还在想')).toBe('前言');
});

test('ordinary replies are unchanged', () => {
  expect(visibleReplyText('上海明天多云，最高 21°C。')).toBe('上海明天多云，最高 21°C。');
});

test('a saved reply never keeps leaked reasoning', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fauxAssistantMessage, fauxProvider, fauxText } = await import('@earendil-works/pi-ai/providers/faux');
  const { openApplication } = await import('../src/app/bootstrap.js');
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-reply-text-'));
  const handle = fauxProvider({
    provider: 'fake-leak',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  handle.appendResponses([fauxAssistantMessage(fauxText('参数校验失败，换个写法</think>了解，这段对话里我会参考。'))]);
  const app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  try {
    const daily = app.bots.list().find(bot => bot.isMain)!;
    const task = app.tasks.send(daily.botId, '我在上海做产品', 'leak-1');
    await app.waitForTask(task.taskId, 10_000);
    expect(app.tasks.get(task.taskId).response).toBe('了解，这段对话里我会参考。');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
