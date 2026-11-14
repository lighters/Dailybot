import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatMessage, TaskRecord } from '../src/contracts/domain.js';
import { ProductStore } from '../src/storage/product-store.js';
import { productMigrations } from '../src/storage/migrations.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';

// 表情回应 (R1-11 c): one emoji per message, saved and shown, never handed to a model.
describe('reacting to a message', () => {
  let dir: string;
  let store: ProductStore;
  let bots: BotService;
  let tasks: TaskService;
  let botId: string;
  let app: Application | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-reaction-'));
    store = new ProductStore(join(dir, 'product.sqlite'));
    bots = new BotService(store);
    botId = bots.create({ name: '助手', purpose: '测试' }, 'bot-1').bot.botId;
    tasks = new TaskService(store, bots, 10, 0);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const userMessage = (taskId: string) => store.chat(botId).find(m => m.role === 'user' && m.taskId === taskId)!;
  const reply = (taskId: string) => store.chat(botId).find(m => m.role === 'assistant' && m.taskId === taskId)!;
  const finish = (task: TaskRecord, text: string) => {
    store.put('task', task.taskId, { ...tasks.get(task.taskId), status: 'succeeded', response: text });
    store.message(botId, 'assistant', text, task.taskId);
  };

  it('sets, replaces and clears the one reaction of a message, recording an event each time', () => {
    const sent = tasks.send(botId, '周报写好了', 'send-1');
    finish(sent, '收到');
    const message = reply(sent.taskId);
    expect(tasks.react(botId, message.id, '👍').reaction).toBe('👍');
    expect(store.chat(botId).find(m => m.id === message.id)?.reaction).toBe('👍');
    expect(tasks.react(botId, message.id, '❤️').reaction).toBe('❤️');
    expect(tasks.react(botId, message.id, null).reaction).toBeUndefined();
    expect(store.chat(botId).find(m => m.id === message.id)?.reaction).toBeUndefined();
    const events = store.eventsAfter(0).filter(e => e.type === 'message.reacted');
    expect(events.map(e => e.data)).toEqual([
      { messageId: message.id, emoji: '👍' },
      { messageId: message.id, emoji: '❤️' },
      { messageId: message.id, emoji: null },
    ]);
    expect(events.every(e => e.botId === botId && e.taskId === sent.taskId)).toBe(true);
  });

  it('accepts only the fixed emojis, and only chat messages that are still there', () => {
    const sent = tasks.send(botId, '你好', 'send-1');
    finish(sent, '你好');
    const message = userMessage(sent.taskId);
    expect(() => tasks.react(botId, message.id, '🍕')).toThrow('只能用这几个表情回应');
    store.message(botId, 'system', '正在重新生成聊天回复');
    const system = store.chat(botId).find(m => m.role === 'system')!;
    expect(() => tasks.react(botId, system.id, '👍')).toThrow('只能对聊天里的消息回应');
    const other = bots.create({ name: '另一个', purpose: '测试' }, 'bot-2').bot.botId;
    expect(() => tasks.react(other, message.id, '👍')).toThrow('消息不存在');
    tasks.recall(botId, message.id);
    expect(() => tasks.react(botId, message.id, '👍')).toThrow('这条消息已撤回');
    expect(store.eventsAfter(0).filter(e => e.type === 'message.reacted')).toHaveLength(0);
  });

  it('refuses reactions in an archived assistant, as the chat offers no reaction there', () => {
    const sent = tasks.send(botId, '你好', 'send-1');
    finish(sent, '你好');
    bots.finishArchive(botId);
    expect(() => tasks.react(botId, reply(sent.taskId).id, '👍')).toThrow('Bot 已归档');
  });

  it('keeps reactions out of what later tasks hand to the model', () => {
    const sent = tasks.send(botId, '周报写好了', 'send-1');
    finish(sent, '收到');
    tasks.react(botId, reply(sent.taskId).id, '🎉');
    tasks.react(botId, userMessage(sent.taskId).id, '🙏');
    const next = tasks.send(botId, '下一步呢', 'send-2');
    expect(JSON.stringify(next)).not.toMatch(/🎉|🙏/u);
  });

  it('adds the reaction column in migration 9 without touching messages saved before it', () => {
    const path = join(dir, 'migrate.sqlite');
    const legacy = new ProductStore(path, { steps: productMigrations.filter(step => step.to <= 8) });
    const legacyBot = new BotService(legacy).create({ name: '助手', purpose: '测试' }, 'bot-legacy').bot.botId;
    legacy.message(legacyBot, 'user', '旧消息');
    expect(legacy.schemaVersion()).toBe(8);
    legacy.db.close();
    const upgraded = new ProductStore(path);
    try {
      expect(upgraded.schemaVersion()).toBe(productMigrations.at(-1)!.to);
      const columns = (upgraded.db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map(c => c.name);
      expect(columns).toContain('reaction');
      const old = upgraded.chat(legacyBot).find(m => m.content === '旧消息');
      expect(old).toBeDefined();
      expect(old?.reaction).toBeUndefined();
    } finally {
      upgraded.db.close();
    }
  });

  it('sets and clears a reaction over HTTP and lists it in the chat', async () => {
    app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
    const server = await createHttpServer(app);
    try {
      const main = app.bots.list().find(bot => bot.isMain)!;
      const messages = `/api/bots/${main.botId}/messages`;
      const sent = await server.inject({ method: 'POST', url: messages, payload: { content: '你好', requestId: 'r-1' } });
      await app.waitForTask(sent.json().taskId, 10_000);
      const message = app.store.chat(main.botId).find(m => m.role === 'assistant')!;
      const url = `/api/bots/${main.botId}/messages/${message.id}/reaction`;
      const set = await server.inject({ method: 'PUT', url, payload: { emoji: '👍' } });
      expect(set.statusCode).toBe(200);
      expect(set.json().message.reaction).toBe('👍');
      const chat = (await server.inject(`/api/bots/${main.botId}/chat`)).json() as { messages: ChatMessage[] };
      expect(chat.messages.find(m => m.id === message.id)?.reaction).toBe('👍');
      expect((await server.inject({ method: 'PUT', url, payload: { emoji: '🍕' } })).statusCode).toBe(400);
      expect((await server.inject({ method: 'PUT', url, payload: {} })).statusCode).toBe(400);
      const missing = await server.inject({ method: 'PUT', url: `${messages}/missing/reaction`, payload: { emoji: '👍' } });
      expect(missing.statusCode).toBe(404);
      const cleared = await server.inject({ method: 'PUT', url, payload: { emoji: null } });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().message.reaction).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});
