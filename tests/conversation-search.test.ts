import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';

// R4-01 conversation search: the model's history holds the last 20 messages, so "上个月我们定的周会时间是什么" needs a
// search of the assistant's own earlier chat. It reads only this assistant's messages from before the request, never
// recalled ones, and a request with no hit is told to say there is no record rather than guess.
const fixtures: { dir: string; store?: ProductStore; app?: Application }[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.app?.close();
    f.store?.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-conversation-search-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  fixtures.push({ dir, store });
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const bot = bots.create({ name: '会议助手', purpose: '整理会议' }, 'bot').bot;
  const say = (prompt: string, reply: string, requestId: string, botId = bot.botId) => {
    const task = tasks.send(botId, prompt, requestId);
    tasks.finish(task.taskId, 'succeeded', reply);
    return task;
  };
  return { store, bots, tasks, bot, say };
}

test('an earlier message beyond the history window is found with its time and speaker', () => {
  const f = setup();
  f.say('周会以后固定在周二下午 3 点', '好的，周会改到周二 15:00。', 'early');
  for (let i = 0; i < 25; i++) f.say(`无关 ${i}`, '好的', `noise-${i}`);
  const now = f.tasks.send(f.bot.botId, '我们周会定在什么时候？', 'ask');
  expect(now.history.some(m => m.content.includes('周二'))).toBe(false);
  const found = f.tasks.searchConversation(now.taskId, { query: '周会' });
  expect(found.hits.map(h => [h.role, h.snippet])).toEqual([
    ['assistant', '好的，周会改到周二 15:00。'],
    ['user', '周会以后固定在周二下午 3 点'],
  ]);
  expect(found.hits[0]!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  // The request itself is not a hit.
  expect(found.hits.some(h => h.snippet.includes('什么时候'))).toBe(false);
});

test('search never reads another assistant, a recalled message or its reply, or messages after the request', () => {
  const f = setup();
  const other = f.bots.create({ name: '研究助手', purpose: '调研' }, 'bot-2').bot;
  f.say('预算是 30 万', '记下了：预算 30 万。', 'other', other.botId);
  const recalled = f.say('预算是 50 万', '记下了：预算 50 万。', 'recalled');
  const asked = f.store.chat(f.bot.botId).find(m => m.taskId === recalled.taskId && m.role === 'user')!;
  f.tasks.recall(f.bot.botId, asked.id);
  const now = f.tasks.send(f.bot.botId, '预算是多少？', 'ask');
  f.say('预算改成 80 万', '好的，80 万。', 'later');
  const found = f.tasks.searchConversation(now.taskId, { query: '预算' });
  expect(found.hits).toEqual([]);
  expect(found.note).toContain('没有');
});

test('a message recalled while the task runs is no longer found, and a plan prompt is not attributed to the user', () => {
  const f = setup();
  const kept = f.say('报销截止是 25 号', '记下了，报销 25 号截止。', 'kept');
  const now = f.tasks.send(f.bot.botId, '报销什么时候截止？', 'ask');
  const asked = f.store.chat(f.bot.botId).find(m => m.taskId === kept.taskId && m.role === 'user')!;
  f.tasks.recall(f.bot.botId, asked.id);
  expect(f.tasks.searchConversation(now.taskId, { query: '报销' }).hits).toEqual([]);
  const planned = f.tasks.send(f.bot.botId, '整理本周发票', 'plan-run', { origin: 'routine' });
  f.tasks.finish(planned.taskId, 'succeeded', '本周发票 3 张。');
  const later = f.tasks.send(f.bot.botId, '发票整理过了吗？', 'ask-2');
  const hits = f.tasks.searchConversation(later.taskId, { query: '发票' }).hits;
  expect(hits.map(h => [h.role, h.source])).toEqual([['assistant', 'routine'], ['user', 'routine']]);
});

test('a snippet never splits an emoji', () => {
  const f = setup();
  f.say(`${'🎉'.repeat(80)}x改期y${'🎉'.repeat(80)}`, '好的。', 'emoji');
  const now = f.tasks.send(f.bot.botId, '周会改期了吗', 'ask');
  const [hit] = f.tasks.searchConversation(now.taskId, { query: '改期' }).hits;
  // A lone half of a pair does not survive a UTF-8 round trip.
  expect(Buffer.from(hit!.snippet, 'utf8').toString('utf8')).toBe(hit!.snippet);
});

test('a long chat is searched in the database: newest 8 and the full count, without loading every message', () => {
  const f = setup();
  for (let i = 0; i < 600; i++) f.say(i % 50 === 0 ? `Weekly sync 第 ${i} 次` : `闲聊 ${i}`, '好的', `long-${i}`);
  f.say('完成率 50% 左右', '好的。', 'percent');
  const now = f.tasks.send(f.bot.botId, '周会开过几次？', 'ask');
  const read = vi.spyOn(f.store, 'chat');
  const found = f.tasks.searchConversation(now.taskId, { query: 'weekly SYNC' });
  expect(read).not.toHaveBeenCalled();
  expect(found.total).toBe(12);
  expect(found.hits.map(h => h.snippet)).toEqual([550, 500, 450, 400, 350, 300, 250, 200].map(n => `Weekly sync 第 ${n} 次`));
  // Wildcards in what the model typed are plain characters.
  expect(f.tasks.searchConversation(now.taskId, { query: '0%' }).total).toBe(1);
  expect(f.tasks.searchConversation(now.taskId, { query: '1_0' }).total).toBe(0);
});

test('letters fold the same way in the message and the query, full-width and accented ones too', () => {
  const f = setup();
  f.say('ＡＰＩ 文档周五前给到 Äpfel 组', '好的。', 'wide');
  const now = f.tasks.send(f.bot.botId, '文档什么时候给？', 'ask');
  expect(f.tasks.searchConversation(now.taskId, { query: 'ａｐｉ äpfel' }).total).toBe(1);
  expect(f.tasks.searchConversation(now.taskId, { query: 'ＡＰＩ ÄPFEL' }).total).toBe(1);
});

test('a date range narrows the search, and a bad date is refused in words', () => {
  const f = setup();
  f.say('周报模板用三段式', '好的。', 'old');
  const now = f.tasks.send(f.bot.botId, '周报模板是什么？', 'ask');
  expect(f.tasks.searchConversation(now.taskId, { query: '周报', from: '2099-01-01' }).hits).toEqual([]);
  expect(f.tasks.searchConversation(now.taskId, { query: '周报', to: '2099-01-01' }).hits).toHaveLength(1);
  expect(() => f.tasks.searchConversation(now.taskId, { query: '周报', from: '2026-13-01' })).toThrow('日期');
});

test('only chat tasks that read the chat get the tool, and they are told to say when there is no record', () => {
  const f = setup();
  const chat = f.tasks.send(f.bot.botId, '我们之前聊过什么？', 'c1');
  const names = ['search_conversations'];
  const context = { live: true, searchAvailable: false };
  expect(visibleToolNames(chat, context, names).has('search_conversations')).toBe(true);
  expect(visibleToolNames({ ...chat, origin: 'delegation' }, context, names).size).toBe(0);
  expect(visibleToolNames({ ...chat, origin: 'routine' }, context, names).size).toBe(0);
  expect(() => f.tasks.searchConversation(f.tasks.send(f.bot.botId, '计划', 'r1', { origin: 'routine' }).taskId, { query: 'x' }))
    .toThrow('只能在');
  const sourceContext = { taskId: 'x', prompt: 'p', response: 'r', createdAt: chat.createdAt, materials: 'snapshot' as const };
  const revision = { ...chat, sourceContext };
  expect(visibleToolNames(revision, context, names).size).toBe(0);
  const text = buildConversationInstructions({
    task: chat, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: names,
  });
  expect(text).toContain('search_conversations');
  expect(text).toContain('没有记录');
  expect(text).toContain('不是本轮请求');
});

test('in a live chat the model calls the tool and reads the earlier message it found', async () => {
  const handle = fauxProvider({
    provider: 'fake-search',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  let toolResult = '';
  handle.appendResponses([
    fauxAssistantMessage(fauxText('好的，周会改到周二 15:00。')),
    fauxAssistantMessage(fauxToolCall('search_conversations', { query: '周会' }, { id: 's1' }), { stopReason: 'toolUse' }),
    async (context: Context) => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') toolResult = last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
      return fauxAssistantMessage(fauxText('10 月 21 日说过：周会在周二 15:00。'));
    },
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-conversation-search-live-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1, testProviders: [handle.provider] });
  fixtures.push({ dir, app });
  const main = app.bots.list().find(b => b.isMain)!;
  const first = app.tasks.send(main.botId, '周会以后固定在周二下午 3 点', 'live-1');
  await app.waitForTask(first.taskId, 10_000);
  const asked = app.tasks.send(main.botId, '我们周会定在什么时候？', 'live-2');
  await app.waitForTask(asked.taskId, 10_000);
  expect(app.tasks.get(asked.taskId).status).toBe('succeeded');
  expect(JSON.parse(toolResult).hits.map((h: { snippet: string }) => h.snippet)).toContain('好的，周会改到周二 15:00。');
});
