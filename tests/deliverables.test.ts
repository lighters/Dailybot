import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { DeliverableService } from '../src/tasks/deliverables.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { DeliverableCard } from '../web/src/Deliverable';
import { ResultsPanel } from '../web/src/ResultsPanel';
import type { TaskRecord } from '../src/contracts/domain';

type Fixture = { dir: string; store?: ProductStore; app?: Application; server?: Awaited<ReturnType<typeof createHttpServer>> };
const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.server?.close(); await f.app?.close(); f.store?.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});
const REPORT = '# 项目晨报\n\n## 变化\n\n- 帮助页周一上线\n- 导出按钮报错\n\n## 待办\n\n- 截图（林宁）\n- 修复导出（周岚）\n- 上线通知（待定）';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-deliverables-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  fixtures.push({ dir, store });
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const deliverables = new DeliverableService(store);
  tasks.setDeliverableService(deliverables);
  const bot = bots.create({ name: '会议助手', purpose: '晨报' }, 'bot').bot;
  return { store, bots, tasks, deliverables, bot };
}

test('a structured reply becomes a first-version result; short replies and plan confirmations do not', () => {
  const { tasks, deliverables, bot } = setup();
  const task = tasks.send(bot.botId, '生成晨报', 'r1');
  tasks.finish(task.taskId, 'succeeded', REPORT);
  const created = deliverables.forTask(task.taskId)!;
  expect(created).toMatchObject({ botId: bot.botId, taskId: task.taskId, title: '项目晨报', version: 1, rootId: created.id });
  expect(created.previousId).toBeUndefined();
  const short = tasks.send(bot.botId, '你好', 'r2');
  tasks.finish(short.taskId, 'succeeded', '你好，有什么可以帮忙？');
  expect(deliverables.forTask(short.taskId)).toBeUndefined();
  const plan = tasks.send(bot.botId, '每天提醒', 'r3');
  tasks.patch(plan.taskId, { routineResult: { action: 'create', summary: '已创建计划' } });
  tasks.finish(plan.taskId, 'succeeded', REPORT);
  expect(deliverables.forTask(plan.taskId)).toBeUndefined();
});

test('continuing from a result links the new reply as the next version and carries the previous text', () => {
  const { tasks, deliverables, bot, bots } = setup();
  const first = tasks.send(bot.botId, '生成晨报', 'v1');
  tasks.finish(first.taskId, 'succeeded', REPORT);
  const v1 = deliverables.forTask(first.taskId)!;
  for (let i = 0; i < 25; i++) tasks.finish(tasks.send(bot.botId, `无关 ${i}`, `noise-${i}`).taskId, 'succeeded', '好的');
  const second = tasks.send(bot.botId, '把期限改为 10 月 23 日，其余保持上一版', 'v2', { revisionOf: v1.id });
  expect(second.revisionOf).toBe(v1.id);
  expect(second.sourceContext).toMatchObject({ taskId: first.taskId, response: REPORT, materials: 'latest' });
  tasks.finish(second.taskId, 'succeeded', REPORT.replace('待定', '10 月 23 日'));
  const v2 = deliverables.forTask(second.taskId)!;
  expect(v2).toMatchObject({ version: 2, previousId: v1.id, rootId: v1.id, title: '项目晨报' });
  expect(deliverables.versions(v2.id).map(v => v.version)).toEqual([1, 2]);
  const other = bots.create({ name: '别的助手', purpose: '测试' }, 'other').bot;
  expect(() => tasks.send(other.botId, '偷改', 'steal', { revisionOf: v1.id })).toThrow('成果不存在');
  expect(() => tasks.send(bot.botId, '改', 'missing', { revisionOf: 'dlv:missing' })).toThrow('成果不存在');
});

test('results from before this feature are listed after the host starts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-deliverables-backfill-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const bot = bots.create({ name: '会议助手', purpose: '晨报' }, 'bot').bot;
  const old = tasks.send(bot.botId, '生成晨报', 'old');
  tasks.finish(old.taskId, 'succeeded', REPORT);
  expect(store.list('deliverable')).toHaveLength(0);
  store.close();
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);
  fixtures.push({ dir, app, server });
  expect(app.deliverables.forTask(old.taskId)).toMatchObject({ version: 1, title: '项目晨报' });
  const listed = await server.inject({ method: 'GET', url: '/api/deliverables' });
  expect(listed.json().deliverables).toHaveLength(1);
  expect(listed.json().deliverables[0]).toMatchObject({ taskId: old.taskId, botName: '会议助手', title: '项目晨报', version: 1 });
  const searched = await server.inject({ method: 'GET', url: '/api/deliverables?q=周报' });
  expect(searched.json().deliverables).toHaveLength(0);
  const byBot = await server.inject({ method: 'GET', url: `/api/deliverables?q=${encodeURIComponent('会议助手')}` });
  expect(byBot.json().deliverables.map((d: { taskId: string }) => d.taskId)).toEqual([old.taskId]);
  const oldId = app.deliverables.forTask(old.taskId)!.id;
  const one = await server.inject({ method: 'GET', url: `/api/deliverables/${encodeURIComponent(oldId)}` });
  expect(one.json().versions).toHaveLength(1);
  const sent = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: {
    content: '改一下', requestId: 'rev', revisionOf: app.deliverables.forTask(old.taskId)!.id,
  } });
  expect(sent.statusCode).toBe(202);
  expect(sent.json().revisionOf).toBe(app.deliverables.forTask(old.taskId)!.id);
});

test('the result card shows its version and offers 继续修改; the results panel lists and searches', () => {
  const task = {
    taskId: 't2', runId: 'r', botId: 'b', revision: 1, prompt: '改', botSnapshot: {}, history: [], status: 'succeeded', phase: '',
    maxRequests: 1,
    delayMs: 0, createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z', response: REPORT,
  } as unknown as TaskRecord;
  const deliverable: Deliverable = {
    id: 'dlv:t2', botId: 'b', taskId: 't2', title: '项目晨报', version: 2, rootId: 'dlv:t1', previousId: 'dlv:t1',
    createdAt: '2026-10-18T00:00:00Z',
  };
  const card = renderToStaticMarkup(createElement(DeliverableCard, { task, deliverable, onRevise() {} }));
  expect(card).toContain('第 2 版');
  expect(card).toContain('继续修改');
  const panel = renderToStaticMarkup(createElement(ResultsPanel, {
    deliverables: [
      { ...deliverable, botName: '会议助手' },
      { ...deliverable, id: 'dlv:t9', taskId: 't9', title: '周会纪要', version: 1, botName: '会议助手' },
    ],
    query: '晨报', onQuery() {}, onOpen() {},
  }));
  expect(panel).toContain('项目晨报');
  expect(panel).not.toContain('周会纪要');
  expect(panel).toContain('会议助手');
});

// Review 2026-10-24: a turn that asked a question card is not a result, but one saved before that rule can be removed.
test('a turn that asked a question card is not a candidate, and an earlier saved one can still be removed', () => {
  const { store, tasks, deliverables, bot } = setup();
  const asked = tasks.send(bot.botId, '整理晨报', 'q1');
  store.put('task', asked.taskId, { ...tasks.get(asked.taskId), questionId: 'question_1' });
  tasks.finish(asked.taskId, 'succeeded', REPORT);
  expect(deliverables.forTask(asked.taskId)).toBeUndefined();

  const before = tasks.send(bot.botId, '生成晨报', 'q2');
  tasks.finish(before.taskId, 'succeeded', REPORT);
  deliverables.setSaved(tasks.get(before.taskId), true);
  store.put('task', before.taskId, { ...tasks.get(before.taskId), questionId: 'question_2' });
  const later = tasks.get(before.taskId);
  expect(() => deliverables.setSaved(later, true)).toThrow('仅能保存已完成的普通回复为成果');
  expect(deliverables.setSaved(later, false).excluded).toBe(true);
});
