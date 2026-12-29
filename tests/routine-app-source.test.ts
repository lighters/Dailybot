import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import { APP_SOURCE_CHANGED } from '../src/contracts/app-source.js';

const selected = { connectorId: 'gitee', resource: 'team/widgets', revision: 1 };
const other = { ...selected, resource: 'team/docs' };
const receipt = { service: 'Gitee', title: selected.resource };
const plan = { name: '仓库周报', prompt: '整理仓库进展', intervalMinutes: 60, requestId: 'plan' };
const trigger = { source: 'imap', mailbox: 'INBOX' };
const fake = { token: 'fixture' };
let dir: string;
let app: Application;
let botId: string;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
let beforeModel: (() => Promise<void>) | undefined;
let requests: string[];
let login: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-routine-source-'));
  requests = [];
  login = 'test-user';
  app = await openApplication({
    dataDir: dir, delayMs: 1, testSimulation: true,
    testHooks: { afterConversation: () => beforeModel?.() },
    connectorFetch: async input => {
      const path = new URL(String(input)).pathname;
      requests.push(path);
      if (path === '/api/v5/user') return Response.json({ login });
      if (path === '/api/v5/user/repos') return Response.json([selected, other].map(item => ({ full_name: item.resource })));
      const repo = path.match(/^\/api\/v5\/repos\/(team\/(?:widgets|docs))$/u);
      return repo ? Response.json({ full_name: repo[1] }) : new Response('', { status: 404 });
    },
  });
  app.workspace.close();
  botId = app.bots.create({ name: '周报助手' }, 'bot').bot.botId;
  await app.connectors.install('gitee', fake);
  await grantBoth();
  requests.length = 0;
});

afterEach(async () => {
  beforeModel = undefined;
  await server?.close();
  server = undefined;
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

const grantBoth = () => app.connectors.setGrant(botId, 'gitee', [selected.resource, other.resource]);
const revoke = () => app.connectors.setGrant(botId, 'gitee', [other.resource]);
const saved = (id: string) => app.store.get<BotRoutine>('bot-routine', id)!;
const run = (id: string, requestId = 'now') => app.workspace.runRoutineNow(botId, id, requestId);
function result() {
  const task = app.tasks.send(botId, '写一份项目报告', 'source', { appSource: selected });
  app.tasks.finish(task.taskId, 'succeeded', '# 项目报告\n\n项目进展');
  return { taskId: task.taskId, materials: 'latest' as const, title: '项目报告' };
}

test('an in-flight correction cannot broaden a grant or keep using an app after revocation', async () => {
  const selectedJob = app.tasks.send(botId, '本次只读指定仓库', 'selected', { appSource: selected });
  const general = app.tasks.send(botId, '检查仓库', 'general');
  await revoke();
  expect(() => app.tasks.steer(botId, selectedJob.taskId, 1, '查本周', 'edit-one')).toThrow(APP_SOURCE_CHANGED);
  expect(app.tasks.get(selectedJob.taskId).supersededBy).toBeUndefined();
  const narrowed = app.tasks.steer(botId, general.taskId, 1, '查本周', 'edit-two');
  expect(narrowed.connectorGrants?.[0].resources).toEqual([other.resource]);
  await app.dispatcher.cancel(general.taskId);
});

test('the plan form saves only an already granted readable resource and its host-supplied title', async () => {
  const api = server = await createHttpServer(app);
  const url = `/api/bots/${botId}/routines`;
  const create = (appSource: unknown) => api.inject({
    method: 'POST', url, payload: { ...plan, appSource, appSourceReceipt: { title: '伪标题' } },
  });
  for (const source of [null, {}, { ...selected, revision: '1' }, { connectorId: 'wecom', revision: 1, resource: 'chat:c' }]) {
    expect((await create(source)).statusCode).toBe(400);
  }
  for (const source of [{ ...selected, resource: 'team/missing' }, { ...selected, revision: 0 }]) {
    expect((await create(source)).statusCode).toBe(409);
  }
  const created = await create(selected);
  expect(created.statusCode, created.body).toBe(201);
  const routine = created.json<BotRoutine>();
  expect(routine).toMatchObject({ appSource: selected, appSourceReceipt: receipt });
  expect((await create(other)).statusCode).toBe(409);
  const patch = (expectedRevision: number, changes: object) => api.inject({
    method: 'PATCH', url: `${url}/${routine.id}`, payload: { expectedRevision, patch: changes },
  });
  expect((await patch(1, { name: '改名' })).json().appSource).toEqual(selected);
  expect((await patch(1, { appSource: null })).statusCode).toBe(409);
  expect((await patch(2, { appSource: other })).json().appSourceReceipt.title).toBe(other.resource);
  const details = await api.inject({ method: 'GET', url: `/api/bots/${botId}/details` });
  expect(details.json().routines[0]).toMatchObject({ appSource: other, nextRunAt: routine.nextRunAt });
  expect((await patch(3, { appSource: null })).statusCode).toBe(200);
  expect(saved(routine.id).appSource).toBeUndefined();
  expect(saved(routine.id).appSourceReceipt).toBeUndefined();
  expect(requests).toEqual([]);
});

test.each(['latest', 'snapshot'] as const)('plans inherit the result restriction with %s materials, even after detaching', materials => {
  const source = { ...result(), materials };
  const create = (appSource?: typeof selected) => app.workspace.createRoutine(botId, { ...plan, source, appSource });
  expect(() => create(other)).toThrow('来源成果');
  const routine = create();
  expect(routine).toMatchObject({ appSource: selected, appSourceReceipt: receipt, inheritedAppSource: true });
  for (const appSource of [other, null]) {
    expect(() => app.workspace.updateRoutine(botId, routine.id, { appSource }, 1)).toThrow('来源成果');
  }
  const once = run(routine.id);
  expect(once).toMatchObject({ appSource: selected, sourceContext: { taskId: source.taskId, materials } });
  expect(once.connectorGrants?.[0].resources).toEqual([selected.resource]);
  app.tasks.finish(once.taskId, 'succeeded', '完成');
  const detached = app.workspace.updateRoutine(botId, routine.id, { source: null }, 1);
  expect(detached.source).toBeUndefined();
  expect(detached.appSource).toEqual(selected);
  expect(detached.inheritedAppSource).toBeUndefined();
  app.workspace.tick(Date.parse(detached.nextRunAt!));
  const scheduled = app.tasks.get(saved(routine.id).lastTaskId!);
  expect(scheduled.sourceContext).toBeUndefined();
  expect(scheduled.appSource).toEqual(selected);
  expect(scheduled.connectorGrants).toEqual(once.connectorGrants);
  expect(scheduled.history).toEqual([]);
});

test('an older plan made from a scoped result never falls back to the full grant list', () => {
  const source = result();
  const routine = app.workspace.createRoutine(botId, plan);
  const attached = app.workspace.updateRoutine(botId, routine.id, { source }, 1);
  expect(attached.appSource).toEqual(selected);
  app.store.put('bot-routine', routine.id, { ...routine, source });
  expect(run(routine.id).appSource).toEqual(selected);
  expect(app.workspace.updateRoutine(botId, routine.id, { source: null }, 1).appSource).toEqual(selected);
});

test('revocation blocks new work, pauses a due run, and allows a deliberate recovery without changing old receipts', async () => {
  const create = () => app.workspace.createRoutine(botId, { ...plan, appSource: selected });
  const routine = create();
  const manual = run(routine.id);
  app.tasks.finish(manual.taskId, 'succeeded', '完成');
  await revoke();
  expect(create().id).toBe(routine.id);
  expect(run(routine.id).taskId).toBe(manual.taskId);
  expect(() => run(routine.id, 'blocked')).toThrow('重新选择');
  expect(() => app.workspace.updateRoutine(botId, routine.id, { name: '改名' }, 1)).toThrow('重新选择');
  app.workspace.tick(Date.parse(routine.nextRunAt!));
  expect(saved(routine.id)).toMatchObject({ paused: true, revision: 2, lastError: expect.stringContaining('重新选择') });
  expect(() => app.workspace.setRoutine(botId, routine.id, false)).toThrow('重新选择');
  expect(app.tasks.list(botId)).toHaveLength(1);
  expect(app.store.calls(manual.taskId)).toBe(0);
  expect(requests).toEqual([]);
  await grantBoth();
  const resumed = app.workspace.setRoutine(botId, routine.id, false);
  expect(resumed.lastError).toBeUndefined();
  expect(run(routine.id, 'blocked').connectorGrants).toEqual(manual.connectorGrants);
  await revoke();
  expect(app.workspace.setRoutine(botId, routine.id, true).paused).toBe(true);
  expect(app.workspace.deleteRoutine(botId, routine.id).deleted).toBe(true);
});

test.each(['install', 'uninstall'])('pending %s and reconnection never let a plan follow the new connection', async kind => {
  const routine = app.workspace.createRoutine(botId, { ...plan, appSource: selected });
  app.store.put('connector-change', 'gitee', { kind, connectionRevision: 1 });
  const create = () => app.workspace.createRoutine(botId, { ...plan, appSource: selected, requestId: 'again' });
  expect(create).toThrow(/断开|更新/u);
  expect(() => run(routine.id)).toThrow(/断开|更新/u);
  expect(() => app.workspace.updateRoutine(botId, routine.id, { prompt: '调整' }, 1)).toThrow(/断开|更新/u);
  app.workspace.tick(Date.parse(routine.nextRunAt!));
  expect(saved(routine.id).paused).toBe(true);
  expect(app.tasks.list(botId)).toEqual([]);
  app.store.remove('connector-change', 'gitee');
  await app.connectors.install('gitee', fake);
  expect(() => app.workspace.setRoutine(botId, routine.id, false)).toThrow('重新选择');
  expect(() => run(routine.id)).toThrow('重新选择');
  const appSource = { ...selected, revision: 2 };
  const changed = app.workspace.updateRoutine(botId, routine.id, { appSource }, 2);
  expect(changed.paused).toBe(true);
  expect(app.workspace.setRoutine(botId, routine.id, false).appSource).toEqual(appSource);
  expect(run(routine.id).appSource).toEqual(appSource);
});

test('a revocation while waiting for the model ends the task before the first request', async () => {
  const routine = app.workspace.createRoutine(botId, { ...plan, appSource: selected });
  beforeModel = async () => { await revoke(); };
  const manual = run(routine.id);
  await app.waitForTask(manual.taskId);
  expect(app.tasks.get(manual.taskId)).toMatchObject({ status: 'failed', error: expect.stringContaining('授权') });
  expect(app.store.calls(manual.taskId)).toBe(0);
  expect(requests).toEqual([]);
});

test('an account replacement pauses ordinary and dependent plans while another app stays independent', async () => {
  const local = app.workspace.createRoutine(botId, { ...plan, appSource: selected });
  const ordinary = app.workspace.createRoutine(botId, { ...plan, requestId: 'ordinary' });
  const connectorId = 'feishu';
  const resource = 'chat:oc_1';
  app.store.put('connector-install', connectorId, { connectorId, connectionRevision: 1, status: 'connected' });
  app.store.put('connector-grant', `${botId}:${connectorId}`, { botId, connectorId, resources: [resource] });
  const appSource = { connectorId, resource, revision: 1 };
  const independent = app.workspace.createRoutine(botId, { ...plan, appSource, requestId: 'feishu' });
  login = 'another-user';
  await app.connectors.install('gitee', fake);
  expect(saved(local.id).paused).toBe(true);
  expect(saved(ordinary.id).paused).toBe(true);
  expect(saved(independent.id).paused).toBe(false);
  expect(run(independent.id).appSource).toEqual(appSource);
});

test('mail triggers cannot be combined with an app scope, including result bindings and model changes', async () => {
  const source = result();
  for (const choice of [{ appSource: selected }, { source }]) {
    expect(() => app.workspace.createRoutine(botId, { ...plan, ...choice, trigger })).toThrow('邮件');
  }
  const routine = app.workspace.createRoutine(botId, { ...plan, appSource: selected });
  expect(() => app.workspace.updateRoutine(botId, routine.id, { trigger }, 1)).toThrow('邮件');
  const edit = { action: 'update' as const, routineId: routine.id, expectedRevision: 1 };
  expect(app.workspace.mailTriggerProblem(botId, { ...edit, trigger })).toContain('应用资料');
  const injected = { ...edit, prompt: '读取其他仓库', appSource: null };
  app.workspace.applyRoutineAction(botId, injected, 'model');
  expect(saved(routine.id).appSource).toEqual(selected);
  const message = app.tasks.send(botId, '修改仓库周报计划为每天九点', 'model-edit');
  const changed = app.workspace.executeForTask(message.taskId, { ...injected, expectedRevision: 2 });
  expect(saved(routine.id).appSource).toEqual(selected);
  expect(JSON.stringify(changed)).not.toContain(selected.resource);
  app.store.put('bot-routine', routine.id, { ...routine, trigger });
  await expect(app.workspace.dryRunRoutine(botId, routine.id)).rejects.toThrow('应用资料');
});

test('a scoped plan compares only successful runs of the same selected resource', () => {
  const routine = app.workspace.createRoutine(botId, { ...plan, appSource: selected, notifyOnlyOnChange: true });
  const initial = run(routine.id);
  app.tasks.finish(initial.taskId, 'succeeded', '最初的统计数字');
  expect(run(routine.id, 'same').previousRun?.taskId).toBe(initial.taskId);
  app.tasks.finish(saved(routine.id).lastTaskId!, 'failed');
  app.workspace.updateRoutine(botId, routine.id, { appSource: other }, 1);
  const different = run(routine.id, 'other');
  expect(different.previousRun).toBeUndefined();
  expect(different.history).toEqual([]);
  expect(different.appSource).toEqual(other);
});

test('changing the selected connection never transfers a previous reply or digest to another account', async () => {
  const routine = app.workspace.createRoutine(botId, { ...plan, notifyOnlyOnChange: true, saveResults: true });
  const select = (appSource: typeof selected | null) =>
    app.workspace.updateRoutine(botId, routine.id, { appSource }, saved(routine.id).revision);
  const first = run(routine.id);
  const url = 'https://example.org/release';
  app.tasks.publishDigest(first.taskId, [{
    title: '旧动态', topic: '仓库', body: '新增功能', why: '更新日志', source: { url, firsthand: true, verified: false },
  }]);
  app.tasks.finish(first.taskId, 'succeeded', '原始计划的报告');
  select(selected);
  const scoped = run(routine.id, 'scoped');
  expect(scoped.previousRun).toBeUndefined();
  app.tasks.finish(scoped.taskId, 'succeeded', '第一个账号的进度');
  login = 'another-user';
  await app.connectors.install('gitee', fake);
  await grantBoth();
  select({ ...selected, revision: 2 });
  app.workspace.setRoutine(botId, routine.id, false);
  const next = run(routine.id, 'replaced');
  expect(next.previousRun).toBeUndefined();
  app.tasks.finish(next.taskId, 'succeeded', '第二个账号的进度');
  select(null);
  const restored = run(routine.id, 'restored');
  expect(restored.previousRun).toEqual({
    taskId: first.taskId, response: '原始计划的报告', digest: [{ title: '旧动态', url }],
  });
  app.tasks.finish(restored.taskId, 'succeeded', '普通计划');
  expect(app.deliverables.period(app.tasks.get(next.taskId))?.previous).toBeUndefined();
  expect(app.deliverables.period(app.tasks.get(restored.taskId))?.previous?.taskId).toBe(first.taskId);
});

test('a stale last-run pointer never uses a different plan with the same resource as the baseline', () => {
  const input = { ...plan, appSource: selected, notifyOnlyOnChange: true };
  const routine = app.workspace.createRoutine(botId, input);
  const another = app.workspace.createRoutine(botId, { ...input, requestId: 'another' });
  const own = run(routine.id);
  app.tasks.finish(own.taskId, 'succeeded', '本计划');
  const unrelated = run(another.id);
  app.tasks.finish(unrelated.taskId, 'succeeded', '其他计划');
  app.store.put('bot-routine', routine.id, { ...saved(routine.id), lastTaskId: unrelated.taskId });
  expect(run(routine.id, 'again').previousRun?.taskId).toBe(own.taskId);
});

test('a legacy unscoped run still works as the baseline when the last-task link is its only plan metadata', () => {
  const routine = app.workspace.createRoutine(botId, { ...plan, notifyOnlyOnChange: true });
  const first = run(routine.id);
  app.tasks.finish(first.taskId, 'succeeded', '上一期');
  app.tasks.patch(first.taskId, { routineExecution: undefined, origin: undefined });
  expect(run(routine.id, 'next').previousRun).toEqual({ taskId: first.taskId, response: '上一期' });
});

test.each(['revisionOf', 'pageReference'] as const)('%s inherits the saved result scope and verifies it on a new request', async mode => {
  const prompt = '写一份项目报告';
  const task = app.tasks.send(botId, prompt, 'write', { appSource: selected });
  const page = app.pages.publish(task.taskId, { instruction: prompt, title: '项目报告', content: '正文' });
  app.tasks.finish(task.taskId, 'succeeded', '文档已保存');
  const detail = app.pages.read(page.id);
  expect(detail).toMatchObject({ appSource: selected, appSourceReceipt: receipt });
  expect(detail).not.toHaveProperty('connectorGrants');
  const pageReference = { id: page.id, version: page.version };
  const options = mode === 'revisionOf' ? { revisionOf: page.id } : { pageReference };
  const revise = (key: string, appSource?: typeof selected) =>
    app.tasks.send(botId, '修改文档标题', key, { ...options, appSource });
  expect(() => revise('revise', other)).toThrow('来源成果');
  const revision = revise('revise');
  expect(revision).toMatchObject({ appSource: selected, appSourceReceipt: receipt });
  if (mode === 'pageReference') expect(revision.pageReference).not.toHaveProperty('appSourceReceipt');
  else expect(revision.pageReference).toBeUndefined();
  expect(revision.connectorGrants).toEqual(task.connectorGrants);
  const read = app.tasks.send(botId, '总结报告', 'read', { pageReference, appSource: other });
  expect(read.pageReference?.action).toBe('read');
  expect(read.appSource).toEqual(other);
  await revoke();
  expect(revise('revise').taskId).toBe(revision.taskId);
  expect(() => revise('new')).toThrow('重新选择');
});

test('replying to a question about an automatically saved plan result stays scoped and can retry after re-grant', async () => {
  const routine = app.workspace.createRoutine(botId, { ...plan, appSource: selected, saveResults: true });
  const task = run(routine.id);
  app.tasks.finish(task.taskId, 'succeeded', '新增三条问题。');
  const report = app.deliverables.forTask(task.taskId)!;
  expect(report.savedByRoutine).toBe(true);
  const revision = app.tasks.send(botId, '补充风险', 'revise', { revisionOf: report.id });
  expect(revision.appSource).toEqual(selected);
  const question = app.questions.ask(revision.taskId, {
    title: '确认重点', questions: [{ id: 'focus', prompt: '重点是什么', kind: 'text' }],
  });
  if (!('questionId' in question)) throw new Error('expected question');
  app.tasks.finish(revision.taskId, 'succeeded', '请确认重点');
  const answer = () => app.questions.answer(question.questionId, {
    answers: { focus: '工期' }, expectedRevision: 1, requestId: 'answer',
  });
  await revoke();
  expect(answer).toThrow('重新选择');
  await grantBoth();
  expect(answer().task).toMatchObject({ revisionOf: report.id, appSource: selected, connectorGrants: revision.connectorGrants });
});

test.each([
  ['wecom', 'page:t', '表格 · 排期', '企业微信', 'sheet'],
  ['feishu', 'chat:oc_1', '群 · 项目组', 'Lark', undefined],
] as const)('a saved %s grant supplies the plan and run labels without a lookup', (connectorId, resource, title, service, kind) => {
  const appSource = { connectorId, resource, revision: 3 };
  app.store.put('connector-install', connectorId, {
    connectorId, connectionRevision: 3, principalKey: 'fixture', status: 'connected', settings: { domain: 'larksuite.com' },
  });
  app.store.put('connector-grant', `${botId}:${connectorId}`, { botId, connectorId, resources: [resource], titles: { [resource]: title } });
  const routine = app.workspace.createRoutine(botId, { ...plan, appSource });
  const task = run(routine.id);
  expect(routine.appSourceReceipt).toMatchObject({ service, title });
  expect(routine.appSourceReceipt?.wecomPage).toBe(kind);
  expect(task.appSourceReceipt).toEqual(routine.appSourceReceipt);
  expect(task.connectorGrants).toEqual([{ connectorId, resources: [resource], principalKey: 'fixture', connectionRevision: 3 }]);
  expect(requests).toEqual([]);
});
