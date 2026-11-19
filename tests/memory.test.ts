import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { ProposalService } from '../src/tasks/proposals.js';
import { MemoryService } from '../src/bots/memory.js';
import { MEMORY_MAX_CHARACTERS, MEMORY_MAX_ENTRIES, memoryIntent } from '../src/contracts/memory.js';
import { AppError } from '../src/contracts/domain.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { MemorySection } from '../web/src/MemorySection';
import { ProposalCard } from '../web/src/ProposalCard';
import type { ActionProposal } from '../src/contracts/domain';

type Fixture = { dir: string; store?: ProductStore; app?: Application; server?: Awaited<ReturnType<typeof createHttpServer>> };
const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.server?.close(); await f.app?.close(); f.store?.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-memory-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  fixtures.push({ dir, store });
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const memory = new MemoryService(store, bots);
  const proposals = new ProposalService(store, bots, undefined, tasks, memory);
  tasks.setProposalService(proposals);
  const bot = bots.create({ name: '会议助手', purpose: '晨报' }, 'bot').bot;
  return { store, bots, tasks, memory, proposals, bot };
}

test('only an explicit 记住 asks to remember; questions and negations do not', () => {
  expect(memoryIntent('记住我周会在周一 10 点')).toBe('我周会在周一 10 点');
  expect(memoryIntent('请记住：以后晨报用表格。')).toBe('以后晨报用表格');
  expect(memoryIntent('帮我记一下，客户叫王总')).toBe('客户叫王总');
  expect(memoryIntent('你记得我周会在哪天吗？')).toBeUndefined();
  expect(memoryIntent('不要记住这个')).toBeUndefined();
  expect(memoryIntent('别记住刚才说的')).toBeUndefined();
  expect(memoryIntent('整理会议纪要')).toBeUndefined();
  expect(memoryIntent('记住')).toBeUndefined();
});

test('memories belong to one Bot, are versioned on edit, and have limits', () => {
  const { memory, bot, bots } = setup();
  const added = memory.add(bot.botId, { content: '周会在周一 10 点', requestId: 'm1' });
  expect(added).toMatchObject({ botId: bot.botId, content: '周会在周一 10 点', revision: 1 });
  expect(memory.add(bot.botId, { content: '周会在周一 10 点', requestId: 'm1' })).toEqual(added);
  const edited = memory.update(bot.botId, added.id, 1, '周会改到周二 10 点');
  expect(edited).toMatchObject({ revision: 2, content: '周会改到周二 10 点' });
  expect(() => memory.update(bot.botId, added.id, 1, '过期')).toThrow(AppError);
  const other = bots.create({ name: '别的助手', purpose: '测试' }, 'other').bot;
  expect(memory.list(other.botId)).toEqual([]);
  expect(() => memory.remove(other.botId, added.id)).toThrow('记忆不存在');
  const tooLong = { content: '长'.repeat(MEMORY_MAX_CHARACTERS + 1), requestId: 'long' };
  expect(() => memory.add(bot.botId, tooLong)).toThrow(`${MEMORY_MAX_CHARACTERS}`);
  for (let i = 1; i < MEMORY_MAX_ENTRIES; i++) memory.add(bot.botId, { content: `记忆 ${i}`, requestId: `fill-${i}` });
  expect(() => memory.add(bot.botId, { content: '再来一条', requestId: 'overflow' })).toThrow(`${MEMORY_MAX_ENTRIES}`);
  memory.remove(bot.botId, added.id);
  expect(memory.list(bot.botId).some(m => m.id === added.id)).toBe(false);
});

test('a task freezes the memories confirmed at that moment; later edits do not reach it', () => {
  const { tasks, memory, bot } = setup();
  const first = memory.add(bot.botId, { content: '周会在周一 10 点', requestId: 'm1' });
  const task = tasks.send(bot.botId, '准备下周会议', 'send');
  expect(task.memoryContext).toEqual([{ id: first.id, content: '周会在周一 10 点', revision: 1 }]);
  memory.update(bot.botId, first.id, 1, '周会改到周二');
  memory.add(bot.botId, { content: '客户叫王总', requestId: 'm2' });
  expect(tasks.get(task.taskId).memoryContext).toEqual([{ id: first.id, content: '周会在周一 10 点', revision: 1 }]);
  const summary = tasks.send(bot.botId, '摘要', 'summary', { origin: 'summary' });
  expect(summary.memoryContext).toBeUndefined();
});

test('记住 in a message makes a proposal; the memory exists only after the user confirms', () => {
  const { tasks, proposals, memory, bot } = setup();
  const task = tasks.send(bot.botId, '记住我周会在周一 10 点', 'remember');
  const pending = proposals.listForTask(task.taskId);
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({ tool: 'remember', status: 'pending', args: { content: '我周会在周一 10 点' }, summary: '记住：我周会在周一 10 点' });
  expect(memory.list(bot.botId)).toEqual([]);
  const confirmed = proposals.confirm(pending[0].proposalId, 'c1');
  expect(confirmed.status).toBe('confirmed');
  expect(memory.list(bot.botId)).toHaveLength(1);
  expect(memory.list(bot.botId)[0]).toMatchObject({ content: '我周会在周一 10 点', sourceTaskId: task.taskId });
  expect(proposals.confirm(pending[0].proposalId, 'c1').status).toBe('confirmed');
  expect(memory.list(bot.botId)).toHaveLength(1);
  const declined = tasks.send(bot.botId, '记住客户叫王总', 'decline');
  proposals.dismiss(proposals.listForTask(declined.taskId)[0].proposalId);
  expect(memory.list(bot.botId)).toHaveLength(1);
  expect(proposals.listForTask(tasks.send(bot.botId, '整理纪要', 'plain').taskId)).toEqual([]);
  const scheduled = tasks.send(bot.botId, '记住每天的晨报', 'routine-text', { origin: 'routine' });
  expect(proposals.listForTask(scheduled.taskId)).toEqual([]);
  const long = tasks.send(bot.botId, `记住${'长'.repeat(MEMORY_MAX_CHARACTERS + 20)}`, 'long');
  const longProposal = proposals.listForTask(long.taskId)[0];
  expect((longProposal.args.content as string).length).toBe(MEMORY_MAX_CHARACTERS);
  expect(longProposal.summary).toContain('已截断');
});

test('a hand-over child carries the specialist\u2019s own memories, not the main assistant\u2019s', async () => {
  const { HandoffService } = await import('../src/tasks/handoff.js');
  const { store, bots, tasks, memory } = setup();
  const main = bots.list().find(b => b.isMain)!;
  const specialist = bots.create({ name: '研究助手', purpose: '核对来源' }, 'specialist').bot;
  memory.add(main.botId, { content: '主助手的记忆', requestId: 'main-m' });
  const own = memory.add(specialist.botId, { content: '研究助手偏好表格', requestId: 'spec-m' });
  const handoffs = new HandoffService(store, tasks, bots);
  const parent = tasks.send(main.botId, `让「${specialist.name}」负责：核对来源`, 'parent');
  const child = handoffs.admit(parent.taskId, { botId: specialist.botId, objective: '核对来源' });
  expect(child.memoryContext).toEqual([{ id: own.id, content: '研究助手偏好表格', revision: 1 }]);
});

test('HTTP: memories in details, manual add, edit, delete and a confirmed proposal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-memory-http-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);
  fixtures.push({ dir, app, server });
  const bot = app.bots.create({ name: '会议助手', purpose: '晨报' }, 'bot').bot;
  const added = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/memories`, payload: {
    content: '我的时区是上海', requestId: 'h1',
  } });
  expect(added.statusCode).toBe(201);
  const id = added.json().id as string;
  const edited = await server.inject({ method: 'PATCH', url: `/api/bots/${bot.botId}/memories/${id}`, payload: {
    expectedRevision: 1, content: '我的时区是上海，周会周一',
  } });
  expect(edited.statusCode).toBe(200);
  expect(edited.json().revision).toBe(2);
  const details = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` });
  expect(details.json().memories).toHaveLength(1);
  const sent = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: {
    content: '记住客户叫王总', requestId: 'r1',
  } });
  await app.waitForTask(sent.json().taskId);
  const chat = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/chat` });
  const proposal = chat.json().proposals.find((p: ActionProposal) => p.tool === 'remember');
  expect(proposal.status).toBe('pending');
  const confirmed = await server.inject({ method: 'POST', url: `/api/proposals/${proposal.proposalId}/confirm`, payload: {
    requestId: 'c1',
  } });
  expect(confirmed.statusCode).toBe(200);
  expect((await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` })).json().memories).toHaveLength(2);
  const removed = await server.inject({ method: 'DELETE', url: `/api/bots/${bot.botId}/memories/${id}` });
  expect(removed.statusCode).toBe(200);
  expect((await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` })).json().memories).toHaveLength(1);
});

test('the details section lists memories with edit and delete, and the proposal card names the memory', () => {
  const html = renderToStaticMarkup(createElement(MemorySection, {
    memories: [{
      id: 'm1', botId: 'b', content: '周会在周一 10 点', revision: 2, createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T01:00:00Z',
    }],
    disabled: false, onAdd: async () => true, onEdit: async () => true, onDelete: async () => true,
  }));
  expect(html).toContain('记忆');
  expect(html).toContain('周会在周一 10 点');
  expect(html).toContain('第 2 版');
  expect(html).toContain('aria-label="编辑记忆"');
  expect(html).toContain('aria-label="删除记忆"');
  const proposal: ActionProposal = {
    proposalId: 'p', runId: 'r', taskId: 't', botId: 'b', tool: 'remember', args: { content: '周会在周一 10 点' }, instruction: '记住我周会在周一 10 点',
    summary: '记住：周会在周一 10 点', status: 'pending', createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
  };
  const card = renderToStaticMarkup(createElement(ProposalCard, { proposal, async onConfirm() {}, async onDismiss() {} }));
  expect(card).toContain('记忆提议');
  expect(card).toContain('记住：周会在周一 10 点');
});

test('the model is told that confirmation happens on the card, not in chat', async () => {
  const { buildConversationInstructions } = await import('../src/runtime/instructions.js');
  const { tasks, bot } = setup();
  const task = tasks.send(bot.botId, '记住我周会在周一', 'instr');
  const text = buildConversationInstructions({
    task, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
  });
  expect(text).toContain('提议卡');
  expect(text).toContain('不要让用户在聊天里回复');
});
