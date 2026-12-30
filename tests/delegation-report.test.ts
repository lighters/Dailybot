import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { delegationGap } from '../src/tasks/delegation-report.js';

let app: Application;
let dir: string;
let server: Awaited<ReturnType<typeof createHttpServer>>;
let main: string;
let specialist: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-delegation-report-'));
  app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 1 });
  server = await createHttpServer(app);
  main = app.bots.list().find(bot => bot.isMain)!.botId;
  specialist = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot.botId;
});

afterEach(async () => {
  await server.close();
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

function setup(id: string) {
  const parent = app.tasks.send(main, '让会议助手整理本周纪要', id);
  const child = app.handoffs.admit(parent.taskId, { botId: specialist, objective: '整理本周纪要' });
  return { parent, child };
}

const result = (parent: TaskRecord, child: TaskRecord) =>
  server.inject('/api/tasks/' + parent.taskId + '/delegations/' + child.taskId + '/result');

test('the lead chat carries a short excerpt, scoped reading links and gaps, with no duplicate bodies', async () => {
  const { parent, child } = setup('first');
  const next = setup('other');
  const body = '合成结论。' + '长篇内容'.repeat(2000) + '仅在展开后可见';
  app.tasks.patch(child.taskId, {
    priorDelegations: [{ botName: '校对', status: 'succeeded', response: '前一位完整正文', truncated: true }],
    sharedMaterial: { content: '材料全文', truncated: true },
  });
  const read = (id: string, taskId: string, botId: string, finalUrl: string) => app.store.put('web-evidence', id, {
    taskId, botId, finalUrl, url: 'https://example.org/redirect', excerpt: '网页内容', hash: 'synthetic',
  });
  read('this', child.taskId, specialist, 'https://example.org/review');
  read('copy', child.taskId, specialist, 'https://example.org/review');
  read('other', next.child.taskId, specialist, 'https://example.org/other');
  read('wrong', child.taskId, main, 'https://example.org/wrong');
  read('unsafe', child.taskId, specialist, 'javascript:void(0)');
  read('private', child.taskId, specialist, 'https://user:secret@example.org/private');
  read('token', child.taskId, specialist, 'https://example.org/report?access_token=secret');
  app.tasks.finish(child.taskId, 'succeeded', body);
  app.tasks.finish(parent.taskId, 'succeeded', '主助手总结');
  app.tasks.finish(next.child.taskId, 'succeeded', '另一个任务');
  app.tasks.finish(next.parent.taskId, 'succeeded', '另一项总结');
  const calls = app.store.calls();
  const chat = (await server.inject('/api/bots/' + main + '/chat')).json();
  const listed = chat.delegatedTasks.find((item: TaskRecord) => item.taskId === child.taskId);
  expect(listed.response).toBeUndefined();
  expect(listed.report.excerpt).toMatch(/^合成结论。/u);
  expect(listed.report.excerpt.length).toBeLessThanOrEqual(280);
  expect(listed.report.sources).toEqual(['https://example.org/review']);
  expect(listed.report.materialTruncated).toBe(true);
  expect(listed.priorDelegations).toEqual([{ botName: '校对', status: 'succeeded', truncated: true }]);
  for (const hidden of ['材料全文', '前一位完整正文', '网页内容', '仅在展开后可见', 'secret', 'wrong', 'javascript:']) {
    expect(JSON.stringify(listed)).not.toContain(hidden);
  }
  expect((await result(parent, child)).json()).toEqual({ response: body });
  expect((await result(next.parent, child)).statusCode).toBe(404);
  app.tasks.patch(child.taskId, { groupId: 'other-group' });
  expect((await result(parent, child)).statusCode).toBe(404);
  app.tasks.patch(child.taskId, { groupId: undefined });
  expect(app.store.calls()).toBe(calls);
  app.tasks.patch(child.taskId, { messageRecalledAt: new Date().toISOString() });
  expect((await result(parent, child)).statusCode).toBe(404);
  const recalled = (await server.inject('/api/bots/' + main + '/chat')).json().delegatedTasks
    .find((item: TaskRecord) => item.taskId === child.taskId);
  expect(recalled.response).toBeUndefined();
  expect(recalled.report).toBeUndefined();
});

test('stopping a specialist never accepts a late reply or cancels its parent or another request', async () => {
  const { parent, child } = setup('stop');
  const separate = app.tasks.send(main, '另外一项请求', 'separate');
  app.tasks.requestCancel(child.taskId);
  app.tasks.finish(child.taskId, 'succeeded', '迟到回复');
  expect(app.tasks.get(child.taskId)).toMatchObject({ status: 'cancelled', cancellationPending: true });
  expect(app.tasks.get(child.taskId).response).toBeUndefined();
  expect(app.tasks.get(parent.taskId).status).toBe('queued');
  expect(app.tasks.get(separate.taskId).status).toBe('queued');
  app.tasks.settleCancel(child.taskId);
  app.tasks.finish(parent.taskId, 'succeeded', '该项未完成');
  app.tasks.finish(separate.taskId, 'succeeded', '独立回答');
  expect((await result(parent, child)).statusCode).toBe(404);
  expect((await server.inject('/api/bots/' + main + '/chat')).body).not.toContain('迟到回复');
});
test('the parent gets the same source gap without receiving URLs or relying on the reply', () => {
  const { child } = setup('gap');
  const current: TaskRecord = { ...child, status: 'succeeded', prompt: '请分别附网页来源', response: '已核对 https://example.org' };
  const link = (url: string) => app.store.put('web-evidence', 'proof', { botId: child.botId, taskId: child.taskId, finalUrl: url });
  expect(delegationGap(app.store, current)).toContain('网页');
  link('https://example.org/?access_token=synthetic');
  expect(delegationGap(app.store, current)).toContain('网页');
  link('https://example.org/article');
  expect(delegationGap(app.store, current)).toBeUndefined();
});
