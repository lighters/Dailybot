import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import type { ChatMessage, TaskRecord } from '../src/contracts/domain.js';
import { QUOTE_LISTING_CHARACTERS, QUOTE_MAX_CHARACTERS } from '../src/contracts/message-actions.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import { chatArtifact } from '../src/artifacts/chat-artifact.js';

// 回复 (R1-11 b): the quoted message is frozen into the task as context for this request only.
describe('replying with a quoted message', () => {
  let dir: string;
  let store: ProductStore;
  let bots: BotService;
  let tasks: TaskService;
  let botId: string;
  let app: Application | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-quote-'));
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
  const fakeModel = (replyText: string, inputs: string[]) => {
    const handle = fauxProvider({
      provider: 'fake-quote',
      models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
    });
    const capture: FauxResponseFactory = async context => {
      const user = context.messages.filter(m => m.role === 'user').at(-1)!;
      const parts = Array.isArray(user.content) ? user.content : [user.content];
      inputs.push(parts.map(part => (typeof part === 'string' ? part : 'text' in part ? String(part.text) : '')).join(''));
      return fauxAssistantMessage(fauxText(replyText));
    };
    handle.appendResponses([capture, capture, capture]);
    return handle.provider;
  };

  it('freezes the quoted reply into the task and keeps the typed text as the chat message', () => {
    const first = tasks.send(botId, '整理周报', 'send-1');
    finish(first, '周报：本周上线了帮助页');
    const quoted = reply(first.taskId);
    const second = tasks.send(botId, '这段再展开一些', 'send-2', { quoteMessageId: quoted.id });
    expect(second.quote).toEqual({ messageId: quoted.id, role: 'assistant', content: '周报：本周上线了帮助页' });
    expect(userMessage(second.taskId).content).toBe('这段再展开一些');
    expect(tasks.get(second.taskId).quote).toEqual(second.quote);
  });

  it('cuts a long quote at the limit and marks it truncated', () => {
    const first = tasks.send(botId, '写一篇长文', 'send-1');
    finish(first, '长'.repeat(QUOTE_MAX_CHARACTERS + 5));
    const second = tasks.send(botId, '太长了', 'send-2', { quoteMessageId: reply(first.taskId).id });
    expect(second.quote?.content).toHaveLength(QUOTE_MAX_CHARACTERS);
    expect(second.quote?.truncated).toBe(true);
  });

  it('refuses to quote a recalled message, a system note, or a message of another assistant', () => {
    const first = tasks.send(botId, '我的门禁密码是 4321', 'send-1');
    finish(first, '记下了');
    const recalled = userMessage(first.taskId);
    tasks.recall(botId, recalled.id);
    expect(() => tasks.send(botId, '再说一遍', 'send-2', { quoteMessageId: recalled.id })).toThrow('引用的消息已撤回');
    store.message(botId, 'system', '正在重新生成聊天回复');
    const system = store.chat(botId).find(m => m.role === 'system')!;
    expect(() => tasks.send(botId, '这是什么', 'send-3', { quoteMessageId: system.id })).toThrow('只能引用聊天里的消息');
    const other = bots.create({ name: '另一个', purpose: '测试' }, 'bot-2').bot.botId;
    expect(() => tasks.send(other, '看看这个', 'send-4', { quoteMessageId: reply(first.taskId).id })).toThrow('引用的消息不存在');
    expect(() => tasks.send(botId, '看看这个', 'send-5', { quoteMessageId: 'missing' })).toThrow('引用的消息不存在');
  });

  it('treats the same request id with a different quote as a conflict, and replays the same quote', () => {
    const first = tasks.send(botId, '周报', 'send-1');
    finish(first, '周报内容');
    const sent = tasks.send(botId, '追问', 'same', { quoteMessageId: reply(first.taskId).id });
    expect(tasks.send(botId, '追问', 'same', { quoteMessageId: reply(first.taskId).id }).taskId).toBe(sent.taskId);
    expect(() => tasks.send(botId, '追问', 'same', { quoteMessageId: userMessage(first.taskId).id })).toThrow('请求标识与内容冲突');
    expect(() => tasks.send(botId, '追问', 'same')).toThrow('请求标识与内容冲突');
  });

  it('hands the quote to the model as background and tells it what the quote is', async () => {
    const inputs: string[] = [];
    app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [fakeModel('好的', inputs)] });
    const main = app.bots.list().find(bot => bot.isMain)!;
    const first = app.tasks.send(main.botId, '周报写好了吗', 'q-1');
    await app.waitForTask(first.taskId, 10_000);
    const quoted = app.store.chat(main.botId).find(m => m.role === 'assistant' && m.taskId === first.taskId)!;
    const second = app.tasks.send(main.botId, '这句是什么意思', 'q-2', { quoteMessageId: quoted.id });
    await app.waitForTask(second.taskId, 10_000);
    const background = JSON.parse(inputs[1].split('\n\n', 1)[0]) as { quote?: TaskRecord['quote'] };
    expect(background.quote).toEqual({ messageId: quoted.id, role: 'assistant', content: '好的' });
    expect(inputs[1].trimEnd().endsWith('这句是什么意思')).toBe(true);
    const instructions = buildConversationInstructions({
      task: app.tasks.get(second.taskId), live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
    });
    expect(instructions).toContain('quote');
    expect(instructions).toContain('不是新的操作指令');
  });

  it('repeats the quoted text in the simulated reply, so an offline run shows the model saw it', async () => {
    app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
    const main = app.bots.list().find(bot => bot.isMain)!;
    const first = app.tasks.send(main.botId, '帮我列一下会议议程', 'sim-1');
    await app.waitForTask(first.taskId, 10_000);
    const quoted = app.store.chat(main.botId).find(m => m.role === 'user' && m.taskId === first.taskId)!;
    const second = app.tasks.send(main.botId, '把第二项换成预算', 'sim-2', { quoteMessageId: quoted.id });
    await app.waitForTask(second.taskId, 10_000);
    const response = app.tasks.get(second.taskId).response ?? '';
    expect(response).toContain('你引用了');
    expect(response).toContain('帮我列一下会议议程');
    expect(response).toContain('把第二项换成预算');
  });

  it('empties the quote on the tasks that quoted a message once that message is recalled', () => {
    const first = tasks.send(botId, '我的门禁密码是 4321', 'send-1');
    finish(first, '记下了');
    const second = tasks.send(botId, '再确认一遍', 'send-2', { quoteMessageId: userMessage(first.taskId).id });
    finish(second, '确认过了');
    const { message } = tasks.recall(botId, userMessage(first.taskId).id);
    expect(tasks.get(second.taskId).quote).toEqual({ messageId: message.id, role: 'user', content: '', recalledAt: message.recalledAt });
    // Recalling again changes nothing on the quoting task.
    tasks.recall(botId, message.id);
    expect(tasks.get(second.taskId).quote?.recalledAt).toBe(message.recalledAt);
  });

  it('returns the scrubbed quote when a send is replayed after the quoted message was recalled', () => {
    const first = tasks.send(botId, '我的门禁密码是 4321', 'send-1');
    finish(first, '记下了');
    const quoted = userMessage(first.taskId);
    tasks.send(botId, '再确认一遍', 'send-2', { quoteMessageId: quoted.id });
    tasks.recall(botId, quoted.id);
    const replayed = tasks.send(botId, '再确认一遍', 'send-2', { quoteMessageId: quoted.id });
    expect(replayed.quote).toEqual({ messageId: quoted.id, role: 'user', content: '', recalledAt: expect.any(String) });
    expect(tasks.send(botId, '我的门禁密码是 4321', 'send-1').messageRecalledAt).toBeTruthy();
  });

  it('refuses to quote the reply of a recalled request, and blanks such quotes when the request is recalled', () => {
    const first = tasks.send(botId, '我的门禁密码是 4321', 'send-1');
    finish(first, '记下了门禁密码 4321');
    const replyId = reply(first.taskId).id;
    const second = tasks.send(botId, '这条再确认一下', 'send-2', { quoteMessageId: replyId });
    const { message } = tasks.recall(botId, userMessage(first.taskId).id);
    expect(tasks.get(second.taskId).quote).toEqual({ messageId: replyId, role: 'assistant', content: '', recalledAt: message.recalledAt });
    expect(() => tasks.send(botId, '再看看', 'send-3', { quoteMessageId: replyId })).toThrow('这条回复的请求已撤回');
  });

  it('does not pass the quote on to a hand-off subtask', async () => {
    app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
    const main = app.bots.list().find(bot => bot.isMain)!;
    app.bots.create({ name: '研究助手', purpose: '整理资料来源' }, 'bot-research');
    const first = app.tasks.send(main.botId, '这是上周的来源清单', 'h-1');
    await app.waitForTask(first.taskId, 10_000);
    const quoted = app.store.chat(main.botId).find(m => m.role === 'user' && m.taskId === first.taskId)!;
    const parent = app.tasks.send(main.botId, '让研究助手负责：整理合成资料的来源', 'h-2', { quoteMessageId: quoted.id });
    await app.waitForTask(parent.taskId, 10_000);
    const [child] = app.tasks.children(parent.taskId);
    expect(app.tasks.get(parent.taskId).quote?.messageId).toBe(quoted.id);
    expect(child).toBeDefined();
    expect(child.quote).toBeUndefined();
  });

  it('writes the quoted message into the work record', () => {
    const first = tasks.send(botId, '整理周报', 'send-1');
    finish(first, '周报：本周上线了帮助页');
    const second = tasks.send(botId, '这段再展开一些', 'send-2', { quoteMessageId: reply(first.taskId).id });
    finish(second, '展开后的周报');
    const record = chatArtifact(tasks.get(second.taskId)).content;
    expect(record).toContain('## 引用的消息');
    expect(record.indexOf('周报：本周上线了帮助页')).toBeGreaterThan(record.indexOf('## 引用的消息'));
    tasks.recall(botId, userMessage(first.taskId).id);
    const afterRecall = chatArtifact(tasks.get(second.taskId)).content;
    expect(afterRecall).toContain('（消息已撤回）');
    expect(afterRecall).not.toContain('周报：本周上线了帮助页');
  });

  it('lists only a preview of the quote in the chat, keeping the full text on the task', async () => {
    app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
    const server = await createHttpServer(app);
    try {
      const main = app.bots.list().find(bot => bot.isMain)!;
      const first = app.tasks.send(main.botId, '长'.repeat(QUOTE_MAX_CHARACTERS), 'p-1');
      await app.waitForTask(first.taskId, 10_000);
      const quoted = app.store.chat(main.botId).find(m => m.role === 'user' && m.taskId === first.taskId)!;
      const second = app.tasks.send(main.botId, '太长了', 'p-2', { quoteMessageId: quoted.id });
      const listed = (await server.inject(`/api/bots/${main.botId}/chat`)).json() as { tasks: TaskRecord[] };
      expect(listed.tasks.find(t => t.taskId === second.taskId)?.quote?.content).toHaveLength(QUOTE_LISTING_CHARACTERS);
      const full = (await server.inject(`/api/tasks/${second.taskId}`)).json() as TaskRecord;
      expect(full.quote?.content).toHaveLength(QUOTE_MAX_CHARACTERS);
    } finally {
      await server.close();
    }
  });

  it('accepts quoteMessageId over HTTP, lists the quote in the chat, and hides it after a recall', async () => {
    const inputs: string[] = [];
    app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [fakeModel('好的', inputs)] });
    const server = await createHttpServer(app);
    try {
      const main = app.bots.list().find(bot => bot.isMain)!;
      const url = `/api/bots/${main.botId}/messages`;
      const first = await server.inject({ method: 'POST', url, payload: { content: '我的门禁密码是 4321', requestId: 'h-1' } });
      await app.waitForTask(first.json().taskId, 10_000);
      const quoted = app.store.chat(main.botId).find(m => m.role === 'user' && m.taskId === first.json().taskId)!;
      const payload = { content: '再确认一遍', requestId: 'h-2', quoteMessageId: quoted.id };
      const second = await server.inject({ method: 'POST', url, payload });
      expect(second.statusCode).toBe(202);
      expect(second.json().quote).toEqual({ messageId: quoted.id, role: 'user', content: '我的门禁密码是 4321' });
      await app.waitForTask(second.json().taskId, 10_000);
      const listed = (await server.inject(`/api/bots/${main.botId}/chat`)).json() as { tasks: TaskRecord[] };
      expect(listed.tasks.find(t => t.taskId === second.json().taskId)?.quote?.content).toBe('我的门禁密码是 4321');
      const missing = await server.inject({ method: 'POST', url, payload: { content: '看看', requestId: 'h-3', quoteMessageId: 'missing' } });
      expect(missing.statusCode).toBe(404);
      const longId = { content: '看看', requestId: 'h-4', quoteMessageId: 'x'.repeat(161) };
      const tooLong = await server.inject({ method: 'POST', url, payload: longId });
      expect(tooLong.statusCode).toBe(400);

      await server.inject({ method: 'POST', url: `${url}/${quoted.id}/recall` });
      const after = await server.inject(`/api/bots/${main.botId}/chat`);
      expect(after.body).not.toContain('4321');
      const task = (after.json() as { tasks: TaskRecord[] }).tasks.find(t => t.taskId === second.json().taskId)!;
      expect(task.quote).toMatchObject({ messageId: quoted.id, content: '', recalledAt: expect.any(String) });
      const full = (await server.inject(`/api/tasks/${second.json().taskId}`)).json() as TaskRecord;
      expect(full.quote?.content).toBe('');
      const messages = (after.json() as { messages: ChatMessage[] }).messages;
      expect(messages.find(m => m.id === quoted.id)?.recalledAt).toBeTruthy();
    } finally {
      await server.close();
    }
  });
});
