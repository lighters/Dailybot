import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ActionProposal, TaskRecord } from '../src/contracts/domain.js';
import { ProductStore } from '../src/storage/product-store.js';
import { productMigrations } from '../src/storage/migrations.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { SummaryService, updateContextSettings } from '../src/bots/summary.js';
import { openApplication } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { ProposalService } from '../src/tasks/proposals.js';
import { WorkspaceService } from '../src/bots/workspace.js';

describe('recalling a sent message', () => {
  let dir: string;
  let store: ProductStore;
  let bots: BotService;
  let tasks: TaskService;
  let botId: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-recall-'));
    store = new ProductStore(join(dir, 'product.sqlite'));
    bots = new BotService(store);
    botId = bots.create({ name: '助手', purpose: '测试' }, 'bot-1').bot.botId;
    tasks = new TaskService(store, bots, 10, 0);
  });

  afterEach(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const userMessage = (taskId: string) => store.chat(botId).find(m => m.role === 'user' && m.taskId === taskId)!;
  const finish = (task: TaskRecord, reply: string) => {
    store.put('task', task.taskId, { ...tasks.get(task.taskId), status: 'succeeded', response: reply });
    store.message(botId, 'assistant', reply, task.taskId);
  };

  it('hides the text, keeps the exchange out of later history, and is idempotent', () => {
    const first = tasks.send(botId, '我的门禁密码是 4321', 'send-1');
    finish(first, '记下了门禁密码');
    const message = userMessage(first.taskId);

    const recalled = tasks.recall(botId, message.id);
    expect(recalled.message.recalledAt).toBeTruthy();
    const shown = store.chat(botId).find(m => m.id === message.id)!;
    expect(shown.content).toBe('');
    expect(shown.recalledAt).toBe(recalled.message.recalledAt);
    expect(tasks.get(first.taskId).messageRecalledAt).toBe(recalled.message.recalledAt);
    // The reply stays visible: only the recalled message loses its text.
    expect(store.chat(botId).find(m => m.role === 'assistant' && m.taskId === first.taskId)?.content).toBe('记下了门禁密码');

    const next = tasks.send(botId, '明天提醒我开会', 'send-2');
    const history = JSON.stringify(next.history);
    expect(history).not.toContain('4321');
    expect(history).not.toContain('记下了门禁密码');

    expect(tasks.recall(botId, message.id).message.recalledAt).toBe(recalled.message.recalledAt);
  });

  it('records the cancellation of a queued task together with the recall', () => {
    const queued = tasks.send(botId, '帮我整理会议纪要', 'send-1');
    const result = tasks.recall(botId, userMessage(queued.taskId).id);
    expect(result.cancel).toBe(true);
    const task = tasks.get(queued.taskId);
    expect(task.status).toBe('cancelled');
    expect(task.cancellationPending).toBe(true);
    expect(task.messageRecalledAt).toBeTruthy();
  });

  it('only recalls messages the user typed in this chat', () => {
    const sent = tasks.send(botId, '你好', 'send-1');
    finish(sent, '你好，有什么要做的？');
    const reply = store.chat(botId).find(m => m.role === 'assistant')!;
    expect(() => tasks.recall(botId, reply.id)).toThrow('只能撤回你自己发出的消息');
    const other = bots.create({ name: '另一个', purpose: '测试' }, 'bot-2').bot.botId;
    expect(() => tasks.recall(other, userMessage(sent.taskId).id)).toThrow('消息不存在');
    const scheduled = tasks.send(botId, '每天的晨报', 'send-2', { origin: 'routine' });
    expect(() => tasks.recall(botId, userMessage(scheduled.taskId).id)).toThrow('只能撤回你自己发出的消息');
  });

  it('does not regenerate a reply for a recalled message', () => {
    const sent = tasks.send(botId, '每天 9 点提醒我', 'send-1');
    store.put('task', sent.taskId, {
      ...tasks.get(sent.taskId), status: 'failed', routineResult: { action: 'create', routineId: 'r1', summary: '已创建' },
    });
    tasks.recall(botId, userMessage(sent.taskId).id);
    expect(() => tasks.retryReply(sent.taskId, 'retry-1')).toThrow('这条消息已撤回');
  });

  it('stops a reply retry that is still running when its request is recalled', () => {
    const sent = tasks.send(botId, '每天九点提醒我写日报', 'send-retry');
    store.put('task', sent.taskId, {
      ...tasks.get(sent.taskId), status: 'failed', routineResult: { action: 'create', routineId: 'r1', summary: '已创建' },
    });
    const retry = tasks.retryReply(sent.taskId, 'retry-running');
    const result = tasks.recall(botId, userMessage(sent.taskId).id);
    expect(result.alsoStop).toEqual([retry.taskId]);
    expect(tasks.get(retry.taskId)).toMatchObject({ status: 'cancelled', messageRecalledAt: expect.any(String) });
  });

  it('leaves recalled exchanges out of the rolling summary', () => {
    updateContextSettings(store, { autoSummary: true });
    const summaries = new SummaryService(store, tasks, bots);
    const secret = tasks.send(botId, '秘密项目代号蓝鲸', 'secret');
    finish(secret, '蓝鲸项目已记录');
    tasks.recall(botId, userMessage(secret.taskId).id);
    for (let i = 1; i <= 44; i++) store.message(botId, i % 2 ? 'user' : 'assistant', `普通消息 ${i}`);
    const summary = summaries.maybeAdmit(botId);
    expect(summary?.prompt).toContain('普通消息 1');
    expect(summary?.prompt).not.toContain('蓝鲸');
  });

  it('dismisses proposals still waiting on the recalled request', () => {
    const sent = tasks.send(botId, '记住我的车牌是 沪A12345', 'send-1');
    const now = new Date().toISOString();
    const proposal: ActionProposal = {
      proposalId: 'p1', runId: sent.runId, taskId: sent.taskId, botId, tool: 'remember', args: { content: '车牌 沪A12345' },
      instruction: '记住车牌', summary: '记住车牌', status: 'pending', createdAt: now, updatedAt: now,
    };
    store.put('action-proposal', proposal.proposalId, proposal);
    tasks.recall(botId, userMessage(sent.taskId).id);
    const dismissed = store.get<ActionProposal>('action-proposal', 'p1');
    expect(dismissed?.status).toBe('dismissed');
    // The card keeps its kind and state but none of the recalled words.
    expect(JSON.stringify(dismissed)).not.toContain('沪A12345');
    expect(dismissed).toMatchObject({ tool: 'remember', args: {}, instruction: '', summary: '已随撤回取消' });
  });

  it('accepts no new proposals once the request is recalled', () => {
    const sent = tasks.send(botId, '记住我住在杭州', 'send-1');
    tasks.recall(botId, userMessage(sent.taskId).id);
    const proposals = new ProposalService(store);
    expect(() => proposals.create({
      runId: sent.runId, taskId: sent.taskId, botId, tool: 'remember', args: { content: '住在杭州' },
      instruction: '记住我住在杭州', summary: '记住：住在杭州',
    })).toThrow('任务已停止');
  });

  it('refuses a new plan made from a recalled request\'s result', () => {
    const first = tasks.send(botId, '按报价 98 万写周报', 'send-1');
    finish(first, '周报已写好');
    tasks.recall(botId, userMessage(first.taskId).id);
    const workspace = new WorkspaceService(store, tasks, bots);
    workspace.close();
    expect(() => workspace.createRoutine(botId, {
      name: '周报', prompt: '再写一版', requestId: 'routine-1',
      schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [5], times: ['16:00'] },
      source: { taskId: first.taskId, materials: 'latest', title: '周报' },
    })).toThrow('请求已撤回');
  });

  it('does not hand a recalled request to a plan bound to its result', () => {
    const first = tasks.send(botId, '按客户报价 98 万写周报', 'send-1');
    finish(first, '周报已写好');
    tasks.recall(botId, userMessage(first.taskId).id);
    store.put('bot-routine', 'r1', {
      id: 'r1', botId, name: '周报', prompt: '按这份周报再写一版', revision: 1, paused: false,
      source: { taskId: first.taskId, materials: 'latest', title: '周报' },
    });
    const run = tasks.send(botId, '按这份周报再写一版', 'routine-1', {
      origin: 'routine', routineExecution: { routineId: 'r1', routineName: '周报', scheduledAt: new Date().toISOString(), revision: 1 },
    });
    expect(run.sourceContext?.response).toBe('周报已写好');
    expect(JSON.stringify(run)).not.toContain('98 万');
  });

  it('refuses to recall in an archived assistant, as the chat offers no recall there', () => {
    const sent = tasks.send(botId, '你好', 'send-1');
    bots.finishArchive(botId);
    expect(() => tasks.recall(botId, userMessage(sent.taskId).id)).toThrow('Bot 已归档');
  });
});

describe('recalling a running task through the app', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-recall-running-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('stops the run and settles the cancellation', async () => {
    const app = await openApplication({ dataDir: join(dir, 'data'), delayMs: 400, testSimulation: true });
    try {
      const botId = app.bots.list()[0].botId;
      const task = app.tasks.send(botId, '帮我整理很长的会议纪要', 'running-send');
      const deadline = Date.now() + 5000;
      while (app.tasks.get(task.taskId).status !== 'running' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(app.tasks.get(task.taskId).status).toBe('running');
      const message = app.tasks.chat(botId).find(m => m.role === 'user' && m.taskId === task.taskId)!;
      const result = await app.recallMessage(botId, message.id);
      expect(result.task).toMatchObject({ status: 'cancelled', cancellationPending: false });
      expect(app.tasks.chat(botId).some(m => m.role === 'assistant' && m.taskId === task.taskId)).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe('recall over HTTP and the stored schema', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-recall-http-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('recalls through the API and the chat no longer returns the text', async () => {
    const app = await openApplication({ dataDir: join(dir, 'data'), delayMs: 1, testSimulation: true });
    const server = await createHttpServer(app);
    try {
      const botId = app.bots.list()[0].botId;
      const task = app.tasks.send(botId, '内部报价 98 万', 'http-send');
      await app.cancelTask(task.taskId);
      const message = app.tasks.chat(botId).find(m => m.role === 'user' && m.taskId === task.taskId)!;
      const now = new Date().toISOString();
      app.store.put('action-proposal', 'quoted', {
        proposalId: 'quoted', runId: task.runId, taskId: task.taskId, botId, tool: 'remember', args: { content: '报价 98 万' },
        instruction: '内部报价 98 万', summary: '记住：报价 98 万', status: 'dismissed', createdAt: now, updatedAt: now,
      });
      const url = `/api/bots/${botId}/messages/${message.id}/recall`;
      const first = await server.inject({ method: 'POST', url });
      expect(first.statusCode).toBe(200);
      expect((await server.inject({ method: 'POST', url })).statusCode).toBe(200);
      const chat = await server.inject({ method: 'GET', url: `/api/bots/${botId}/chat` });
      expect(chat.body).not.toContain('98 万');
      expect(chat.json().messages.find((m: { id: string }) => m.id === message.id).recalledAt).toBeTruthy();
      const missing = await server.inject({ method: 'POST', url: `/api/bots/${botId}/messages/nope/recall` });
      expect(missing.statusCode).toBe(404);
    } finally {
      await server.close();
      await app.close();
    }
  });

  it('adds the recalled_at column to an existing database without touching old messages', () => {
    const path = join(dir, 'product.sqlite');
    const store = new ProductStore(path);
    const bots = new BotService(store);
    const botId = bots.create({ name: '助手', purpose: '测试' }, 'bot-1').bot.botId;
    store.message(botId, 'user', '旧消息');
    expect(store.schemaVersion()).toBe(productMigrations.at(-1)!.to);
    store.db.close();
    const raw = new DatabaseSync(path);
    const columns = (raw.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map(c => c.name);
    raw.close();
    expect(columns).toContain('recalled_at');
    const reopened = new ProductStore(path);
    const old = reopened.chat(botId).find(m => m.content === '旧消息');
    expect(old).toBeDefined();
    expect(old?.recalledAt).toBeUndefined();
    reopened.db.close();
  });
});
