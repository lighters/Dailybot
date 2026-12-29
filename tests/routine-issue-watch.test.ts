import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import { NO_CLOSING_MARK } from '../src/contracts/group-chat.js';
import { buildConversationInstructions, buildModelInput } from '../src/runtime/instructions.js';
import { pendingItems } from '../src/tasks/pending.js';

const source = { connectorId: 'gitee', resource: 'team/widgets', revision: 1 };
const other = { ...source, resource: 'team/docs' };
const issueWatch = { number: 'I8ABC' };
const plan = { name: '跟进问题', prompt: '整理下一步', intervalMinutes: 60, requestId: 'plan', appSource: source, issueWatch };
const path = '/api/v5/repos/team/widgets/issues/I8ABC';
const issue = { id: 501, number: 'I8ABC', state: 'open', html_url: 'https://gitee.com/team/widgets/issues/I8ABC' };
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
let dir: string;
let botId: string;
let requests: string[];
let respond: () => Response | Promise<Response>;
let login: string;

async function open() {
  app = await openApplication({
    dataDir: dir, delayMs: 1, testSimulation: true,
    connectorFetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v5/user') return Response.json({ login });
      if (url.pathname === '/api/v5/user/repos') return Response.json([source, other].map(s => ({ full_name: s.resource })));
      const repo = url.pathname.match(/^\/api\/v5\/repos\/(team\/(?:widgets|docs))$/u);
      if (repo) return Response.json({ full_name: repo[1] });
      requests.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
      return url.pathname === path ? respond() : new Response('', { status: 404 });
    },
  });
  app.workspace.close();
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-issue-watch-'));
  requests = [];
  login = 'fixture';
  respond = () => Response.json(issue);
  await open();
  botId = app.bots.create({ name: '项目助理' }, 'bot').bot.botId;
  await app.connectors.install('gitee', { token: 'fixture' });
  await app.connectors.setGrant(botId, 'gitee', [source.resource, other.resource]);
  requests.length = 0;
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

const current = () => app.workspace.details(botId).routines[0];
const due = () => Date.parse(current().nextRunAt!);
const tick = () => app.workspace.tick(due());
const call = `GET https://gitee.com${path}`;
const pending = () => pendingItems(app.store, app.questions, app.computer.commands);

async function checkedForm() {
  const api = server = await createHttpServer(app);
  const url = `/api/bots/${botId}/routines`;
  return (input: object = {}) => api.inject({ method: 'POST', url, payload: { ...plan, checkOnSave: true, ...input } });
}

test('an initial check commits the observed baseline and plan once, without spending a model request', async () => {
  const create = await checkedForm();
  const result = await create({ issueWatchStatus: { baseline: 'closed', state: 'closed' } });
  expect(result.statusCode, result.body).toBe(201);
  const saved = result.json<BotRoutine>();
  expect(saved.issueWatchStatus).toEqual({ state: 'open', baseline: 'open', checkedAt: expect.any(String) });
  expect(current().issueWatchStatus).toEqual(saved.issueWatchStatus);
  expect(requests).toEqual([call]);
  expect(app.tasks.list()).toHaveLength(0);
  expect(app.store.calls()).toBe(0);
  // Even if the first response was lost, retrying after an immediate upstream change cannot reset the baseline.
  respond = () => Response.json({ ...issue, state: 'closed' });
  expect((await create()).json()).toEqual(saved);
  expect((await create({ checkOnSave: false })).statusCode).toBe(409);
  expect((await create({ prompt: '另一个请求' })).statusCode).toBe(409);
  expect(requests).toEqual([call]);
  await tick();
  const [task] = app.tasks.list();
  expect(task.routineExecution?.issueChange).toMatchObject({ from: 'open', to: 'closed', number: issue.number });
  expect(requests).toEqual([call, call]);
});

test('a failed initial check leaves no watch or receipt and the exact form can be retried', async () => {
  const create = await checkedForm();
  for (const input of [
    { issueWatch: undefined }, { appSource: undefined }, { schedule: { kind: 'once', at: new Date(Date.now() + 60_000).toISOString() } },
  ]) expect((await create(input)).statusCode).toBeGreaterThanOrEqual(400);
  expect(requests).toEqual([]);
  respond = () => new Response('', { status: 503 });
  const unavailable = await create();
  expect(unavailable.statusCode).toBe(409);
  expect(unavailable.body).toContain('未添加计划');
  respond = () => Response.json({ ...issue, id: undefined });
  expect((await create()).statusCode).toBe(409);
  expect(app.workspace.details(botId).routines).toHaveLength(0);
  expect(app.tasks.list()).toHaveLength(0);
  respond = () => Response.json(issue);
  expect((await create()).statusCode).toBe(201);
  expect(current().issueWatchStatus?.baseline).toBe('open');
});

test('a slow first read cannot create a routine or establish a baseline after revocation', async () => {
  const create = await checkedForm();
  const { entered, release } = holdCheck();
  const first = create().then(result => result);
  await entered;
  try {
    expect(app.workspace.details(botId).routines).toHaveLength(0);
    expect((await create()).statusCode).toBe(409);
    expect(requests).toEqual([call]);
    await app.connectors.setGrant(botId, 'gitee', [other.resource]);
  } finally {
    release();
  }
  expect((await first).statusCode).toBe(409);
  expect(app.workspace.details(botId).routines).toHaveLength(0);
  expect(app.store.onceResult(`routine:${plan.requestId}`)).toBeUndefined();
  expect(app.tasks.list()).toHaveLength(0);
});

test('only the form enables a scoped, recurring Issue check and a replay cannot change its target', async () => {
  const api = server = await createHttpServer(app);
  const url = `/api/bots/${botId}/routines`;
  const create = (input: object) => api.inject({ method: 'POST', url, payload: { ...plan, ...input } });
  for (const number of ['i8abc', '123', 'I123/other', 'I?#', 'I' + 'X'.repeat(64)]) {
    expect((await create({ issueWatch: { number } })).statusCode).toBe(400);
  }
  for (const input of [
    { appSource: undefined }, { trigger: { source: 'imap', mailbox: 'INBOX' } },
    { schedule: { kind: 'once', at: new Date(Date.now() + 60_000).toISOString() } },
  ]) expect((await create(input)).statusCode).toBeGreaterThanOrEqual(400);
  const result = await create({ issueWatchStatus: { baseline: 'closed' } });
  expect(result.statusCode, result.body).toBe(201);
  const saved = result.json<BotRoutine>();
  expect(saved.issueWatch).toEqual(issueWatch);
  expect(saved.issueWatchStatus).toBeUndefined();
  expect(app.workspace.upcomingPlans()[0]).toMatchObject({ routineId: saved.id, issueWatch });
  expect((await create({})).json().id).toBe(saved.id);
  expect((await create({ issueWatch: { number: 'I8ABD' } })).statusCode).toBe(409);
  const patch = (expectedRevision: number, changes: object) => api.inject({
    method: 'PATCH', url: `${url}/${saved.id}`, payload: { expectedRevision, patch: changes },
  });
  expect((await patch(1, { appSource: other })).statusCode).toBe(409);
  expect((await patch(1, { appSource: null })).statusCode).toBe(409);
  expect((await patch(1, { name: '新计划' })).json().issueWatch).toEqual(issueWatch);
  expect(requests).toEqual([]);
  const check = (expectedRevision: number) => api.inject({
    method: 'POST', url: `${url}/${saved.id}/issue-watch/check`, payload: { expectedRevision },
  });
  expect((await check(1)).statusCode).toBe(409);
  const first = await check(2);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().issueWatchStatus).toEqual({ state: 'open', baseline: 'open', checkedAt: expect.any(String) });
  respond = () => Response.json({ ...issue, state: 'closed' });
  expect((await check(2)).json().issueWatchStatus).toMatchObject({ state: 'closed', baseline: 'open' });
  expect(requests).toEqual([call, call]);
  expect(current().nextRunAt).toBe(saved.nextRunAt);
  expect(app.tasks.list()).toEqual([]);
  expect((await patch(2, { appSource: other, issueWatch })).statusCode).toBe(200);
  expect(current().issueWatchStatus).toBeUndefined();
  expect((await patch(3, { issueWatch: null, appSource: null })).statusCode).toBe(200);
  expect(current().issueWatch).toBeUndefined();
  expect((await check(4)).statusCode).toBe(409);
});

test('the first and unchanged checks cost zero calls, and a change starts exactly one read-only run', async () => {
  const routine = app.workspace.createRoutine(botId, plan);
  await tick();
  expect(current().issueWatchStatus).toMatchObject({ baseline: 'open', state: 'open' });
  expect(due()).toBeGreaterThan(Date.parse(routine.nextRunAt!));
  await tick();
  expect(requests).toEqual([call, call]);
  expect(app.tasks.list()).toEqual([]);
  for (const table of ['calls', 'outbox', 'messages']) {
    expect(app.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  }
  respond = () => Response.json({ ...issue, state: 'progressing', title: 'external-title', body: 'external-body' });
  const when = due();
  await Promise.all([app.workspace.tick(when), app.workspace.tick(when)]);
  expect(requests).toEqual([call, call, call]);
  expect(app.tasks.list()).toHaveLength(1);
  const task = app.tasks.get(current().lastTaskId!);
  expect(task.appSource).toEqual(source);
  expect(task.connectorGrants?.[0].resources).toEqual([source.resource]);
  expect(task.routineExecution).toMatchObject({
    scheduledAt: new Date(when).toISOString(), issueChange: { number: issue.number, from: 'open', to: 'progressing' },
  });
  expect(buildModelInput(task)).toContain('"issueChange"');
  const instructions = buildConversationInstructions({
    task, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
  });
  expect(instructions).toContain('routineExecution.issueChange');
  expect(JSON.stringify([task, current()])).not.toMatch(/external-title|external-body/u);
  expect(buildModelInput(task)).not.toContain('issueWatch');
  expect(current().issueWatchStatus?.baseline).toBe('open');
  app.tasks.finish(task.taskId, 'succeeded', '问题已转为进行中');
  expect(current().issueWatchStatus?.baseline).toBe('progressing');
  await tick();
  expect(app.tasks.list()).toHaveLength(1);
  expect(current().lastTaskId).toBe(task.taskId);
});

test.each([
  { issueWatch: { number: 'I8ABD' } },
  { appSource: other, issueWatch },
  { appSource: null, issueWatch: null },
])('an open editor cannot run a different Issue or resource after a second editor saves %#', async patch => {
  const { id, revision } = app.workspace.createRoutine(botId, plan);
  const api = server = await createHttpServer(app);
  const url = `/api/bots/${botId}/routines/${id}`;
  const run = (expectedRevision: number) => api.inject({
    method: 'POST', url: url + '/run', payload: { requestId: 'manual', expectedRevision },
  });
  const edited = await api.inject({ method: 'PATCH', url, payload: { expectedRevision: revision, patch } });
  expect(edited.statusCode).toBe(200);
  const stale = await run(revision);
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error).toContain('计划已更新');
  expect(current().lastTaskId).toBeUndefined();
  expect(app.tasks.list(botId)).toEqual([]);
  expect(requests).toEqual([]);
  // A refusal never consumed the request id. A new view of the plan can run exactly its saved version.
  const fresh = await run(edited.json().revision);
  expect(fresh.statusCode).toBe(202);
  const task = app.tasks.get(fresh.json().taskId);
  expect(task.appSource).toEqual(edited.json().appSource);
  expect(task.manualIssueNumber).toEqual(edited.json().issueWatch?.number);
  expect(task.routineExecution?.revision).toBe(edited.json().revision);
});

test.each([true, false])('pause or resume uses the displayed plan version (paused=%s)', async paused => {
  const { id } = app.workspace.createRoutine(botId, plan);
  if (paused) app.workspace.setRoutine(botId, id, true);
  const api = server = await createHttpServer(app);
  const url = `/api/bots/${botId}/routines/${id}`;
  const toggle = (expectedRevision: number) => api.inject({
    method: 'POST', url: url + '/state', payload: { paused: !paused, expectedRevision },
  });
  const previous = current();
  const edited = await api.inject({
    method: 'PATCH', url, payload: { expectedRevision: previous.revision, patch: { appSource: null, issueWatch: null } },
  });
  expect(edited.statusCode).toBe(200);
  for (const invalid of [0, 1.5]) expect((await toggle(invalid)).statusCode).toBe(400);
  const stale = await toggle(previous.revision);
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error).toContain('计划已更新');
  expect(current()).toMatchObject({ paused, revision: edited.json().revision, nextRunAt: previous.nextRunAt });
  const fresh = await toggle(edited.json().revision);
  expect(fresh.statusCode).toBe(200);
  expect(fresh.json()).toMatchObject({ paused: !paused, revision: edited.json().revision + 1 });
  const olderClient = await api.inject({ method: 'POST', url: url + '/state', payload: { paused } });
  expect(olderClient.statusCode).toBe(200);
  expect(olderClient.json()).toMatchObject({ paused, revision: fresh.json().revision + 1 });
  expect(app.tasks.list(botId)).toEqual([]);
  expect(requests).toEqual([]);
});

test.each(['pause', 'resume'] as const)('a %s confirmation cannot act on a newly edited plan', action => {
  const { id } = app.workspace.createRoutine(botId, plan);
  const paused = action === 'resume';
  if (paused) app.workspace.setRoutine(botId, id, true);
  const card = (requestId: string, expectedRevision?: number) => {
    const instruction = (paused ? '恢复' : '暂停') + plan.name;
    const task = app.tasks.send(botId, instruction, requestId);
    return app.proposals.create({
      runId: task.runId, taskId: task.taskId, botId, tool: 'manage_routine',
      args: { action, routineId: id, expectedRevision }, instruction, summary: instruction,
    });
  };
  const first = card('explicit', current().revision);
  const second = card('implicit');
  const different = card('different', current().revision + 1);
  const edited = app.workspace.updateRoutine(botId, id, { issueWatch: { number: 'I8ABD' } }, current().revision);
  for (const old of [first, second, different]) {
    const rejected = app.proposals.confirm(old.proposalId, old.taskId);
    expect(rejected.status).toBe('failed');
    expect(rejected.error).toContain('计划已更新');
    expect(current()).toMatchObject({ paused, revision: edited.revision });
  }
  const fresh = card('fresh');
  expect(app.proposals.confirm(fresh.proposalId, 'ok').status).toBe('confirmed');
  expect(app.proposals.confirm(fresh.proposalId, 'again').status).toBe('confirmed');
  expect(current()).toMatchObject({ paused: !paused, revision: edited.revision + 1, issueWatch: edited.issueWatch });
});

test('a pause card without an identifiable version cannot act on a plan', () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  const card = app.proposals.create({
    runId: 'old', taskId: 'old', botId, tool: 'manage_routine', args: { action: 'pause', routineId: id },
    instruction: '暂停计划', summary: '暂停计划',
  });
  expect(app.proposals.confirm(card.proposalId, 'old')).toMatchObject({ status: 'failed', error: expect.stringContaining('版本') });
  expect(current()).toMatchObject({ paused: false, revision: 1 });
});

test('retrying one manual request returns its original task after an edit and never admits a different version', async () => {
  const { id, revision } = app.workspace.createRoutine(botId, plan);
  const api = server = await createHttpServer(app);
  const run = (expectedRevision: number) => api.inject({
    method: 'POST', url: `/api/bots/${botId}/routines/${id}/run`, payload: { requestId: 'manual', expectedRevision },
  });
  for (const invalid of [0, 1.5]) expect((await run(invalid)).statusCode).toBe(400);
  const first = await run(revision);
  expect(first.statusCode).toBe(202);
  const { taskId } = first.json();
  expect((await run(revision)).json().taskId).toBe(taskId);
  const edited = app.workspace.updateRoutine(botId, id, { prompt: '另一项请求', appSource: other, issueWatch: null }, revision);
  const replay = await run(revision);
  expect(replay.statusCode).toBe(202);
  expect(replay.json()).toMatchObject({ taskId, prompt: plan.prompt, appSource: source });
  expect((await run(edited.revision)).statusCode).toBe(409);
  expect(current().lastTaskId).toBe(taskId);
  expect(app.tasks.list(botId)).toHaveLength(1);
});

test('a manual run is independent of the check, and the baseline survives a host restart and preview', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  const run = () => app.workspace.runRoutineNow(botId, id, 'now');
  const manual = run();
  expect(manual.routineExecution?.manual).toBe(true);
  expect(manual.routineExecution?.issueChange).toBeUndefined();
  app.tasks.finish(manual.taskId, 'succeeded', '本次单独运行');
  expect(current().issueWatchStatus).toBeUndefined();
  expect(requests).toEqual([]);
  await tick();
  const next = current().nextRunAt;
  await app.close();
  await open();
  expect(run().taskId).toBe(manual.taskId);
  respond = () => Response.json({ ...issue, state: 'rejected' });
  await app.workspace.checkIssueNow(botId, id, 1);
  expect(current().nextRunAt).toBe(next);
  expect(current().issueWatchStatus).toMatchObject({ state: 'rejected', baseline: 'open' });
  await tick();
  const automatic = app.tasks.get(current().lastTaskId!);
  expect(automatic.routineExecution?.issueChange).toEqual({ number: issue.number, from: 'open', to: 'rejected' });
  await app.waitForTask(automatic.taskId);
  expect(app.tasks.get(automatic.taskId).status).toBe('succeeded');
  expect(app.store.calls(automatic.taskId)).toBeGreaterThan(0);
  await app.close();
  await open();
  expect(current().issueWatchStatus?.baseline).toBe('rejected');
  await tick();
  expect(app.tasks.list()).toHaveLength(2);
});

const incompleteRuns = ['failed', 'cancelled', 'empty', 'truncated', 'question', 'proposal', 'no closing'];
test.each(incompleteRuns)('an incomplete run (%s) leaves the change pending and is never the comparison', async failure => {
  app.workspace.createRoutine(botId, { ...plan, notifyOnlyOnChange: true });
  await tick();
  respond = () => Response.json({ ...issue, state: 'closed' });
  await tick();
  const id = current().lastTaskId!;
  if (failure === 'cancelled') {
    app.tasks.requestCancel(id);
    app.tasks.settleCancel(id);
  } else if (failure === 'failed') {
    app.tasks.finish(id, 'failed', undefined, '模拟失败');
  } else {
    if (failure === 'truncated') app.tasks.patch(id, { responseTruncated: true });
    if (failure === 'question') app.tasks.patch(id, { questionId: 'pending' });
    if (failure === 'proposal') app.tasks.patch(id, { proposalIds: ['pending'] });
    app.tasks.finish(id, 'succeeded', failure === 'empty' ? ' ' : failure === 'no closing' ? NO_CLOSING_MARK : '未完成');
  }
  expect(current().issueWatchStatus).toMatchObject({ baseline: 'open', state: 'closed' });
  await tick();
  expect(current().lastTaskId).not.toBe(id);
  const retry = app.tasks.get(current().lastTaskId!);
  expect(retry.routineExecution?.issueChange?.from).toBe('open');
  expect(retry.previousRun).toBeUndefined();
  app.tasks.finish(current().lastTaskId!, 'succeeded', '已完成');
  expect(current().issueWatchStatus?.baseline).toBe('closed');
});

test('a pending Issue change compares with the last complete result across automatic and manual attempts', async () => {
  const { id } = app.workspace.createRoutine(botId, { ...plan, notifyOnlyOnChange: true });
  await tick();
  const prior = app.workspace.runRoutineNow(botId, id, 'first');
  app.tasks.finish(prior.taskId, 'succeeded', '仍未关闭');
  respond = () => Response.json({ ...issue, state: 'closed' });
  await tick();
  const first = current().lastTaskId!;
  app.tasks.patch(first, { responseTruncated: true });
  app.tasks.finish(first, 'succeeded', '已关闭，下一步…');
  const manual = app.workspace.runRoutineNow(botId, id, 'manual');
  expect(manual.previousRun).toEqual({ taskId: prior.taskId, response: '仍未关闭' });
  app.tasks.patch(manual.taskId, { responseTruncated: true });
  app.tasks.finish(manual.taskId, 'succeeded', '关闭原因是…');
  expect(current().issueWatchStatus?.baseline).toBe('open');
  await tick();
  const retry = app.tasks.get(current().lastTaskId!);
  expect(retry.previousRun).toEqual(manual.previousRun);
  expect(retry.routineExecution?.issueChange).toMatchObject({ from: 'open', to: 'closed' });
  app.tasks.finish(retry.taskId, 'succeeded', '已关闭，进入验收');
  expect(current().issueWatchStatus?.baseline).toBe('closed');
  expect(app.workspace.runRoutineNow(botId, id, 'after').previousRun?.taskId).toBe(retry.taskId);
});

test('a blocked change waits without re-polling every tick and rechecks when budget is restored', async () => {
  app.store.put('settings', 'model', { mode: 'chatgpt', providerId: 'fixture', modelId: 'fixture' });
  app.store.put('settings', 'model-budget', { dailyLiveRequests: 0, perTaskRequests: 12 });
  app.workspace.createRoutine(botId, plan);
  await tick();
  await tick();
  expect(requests).toHaveLength(2);
  expect(current().lastError).toBeUndefined();
  const when = due();
  respond = () => Response.json({ ...issue, state: 'progressing' });
  await tick();
  await app.workspace.tick(when + 1000);
  await app.workspace.tick(when + 2000);
  expect(current().lastError).toContain('预算');
  expect(due()).toBe(when);
  expect(app.tasks.list()).toEqual([]);
  expect(requests).toHaveLength(3);
  app.store.remove('settings', 'model');
  respond = () => Response.json({ ...issue, state: 'closed' });
  await tick();
  const task = app.tasks.get(current().lastTaskId!);
  expect(task.routineExecution?.issueChange).toMatchObject({ from: 'open', to: 'closed' });
  expect(current().lastError).toBeUndefined();
  app.tasks.finish(task.taskId, 'succeeded', '已关闭');
});

test('throttling and outages skip one occurrence without resetting, and a different Issue at the same URL pauses the plan', async () => {
  app.workspace.createRoutine(botId, plan);
  await tick();
  for (const status of [429, 503]) {
    const when = due();
    respond = () => new Response('private-upstream-error', { status });
    await tick();
    await app.workspace.tick(when + 1000);
    expect(current().lastError).toContain('下次按计划再试');
    expect(due()).toBeGreaterThan(when);
    expect(current().paused).toBe(false);
  }
  expect(requests).toHaveLength(3);
  respond = () => Response.json({ ...issue, id: 502, state: 'closed' });
  await tick();
  expect(current().paused).toBe(true);
  expect(current().lastError).toContain('身份');
  expect(current().issueWatchStatus).toMatchObject({ state: 'open', baseline: 'open' });
  expect(app.tasks.list()).toEqual([]);
});

test('only the same watched Issue supplies an earlier reply and delivery, including manual runs', async () => {
  const { id } = app.workspace.createRoutine(botId, { ...plan, notifyOnlyOnChange: true, saveResults: true });
  const edit = (watch: typeof issueWatch | null) =>
    app.workspace.updateRoutine(botId, id, { issueWatch: watch }, current().revision);
  const run = (requestId: string) => {
    const task = app.workspace.runRoutineNow(botId, id, requestId);
    app.tasks.finish(task.taskId, 'succeeded', `第 ${requestId} 次的结果`);
    return app.tasks.get(task.taskId);
  };
  const first = run('first');
  expect(buildModelInput(first)).not.toContain(issue.number);
  edit({ number: 'I8ABD' });
  const another = run('another');
  expect(another.previousRun).toBeUndefined();
  expect(app.deliverables.period(another)?.previous).toBeUndefined();
  edit(null);
  const removed = run('removed');
  expect(removed.previousRun).toBeUndefined();
  expect(app.deliverables.period(removed)?.previous).toBeUndefined();
  edit(issueWatch);
  await tick();
  respond = () => Response.json({ ...issue, state: 'progressing' });
  await tick();
  const automaticId = current().lastTaskId!;
  app.tasks.finish(automaticId, 'succeeded', '已经开始处理');
  const automatic = app.tasks.get(automaticId);
  expect(automatic.previousRun?.taskId).toBe(first.taskId);
  expect(app.deliverables.period(automatic)?.previous?.taskId).toBe(first.taskId);
  const final = run('final');
  expect(final.previousRun?.taskId).toBe(automaticId);
  expect(app.deliverables.period(final)?.previous?.taskId).toBe(automaticId);
});

test.each([401, 403, 404])('a refused Issue request (%i) pauses the plan without exposing the response', async status => {
  app.workspace.createRoutine(botId, plan);
  respond = () => new Response('private-upstream-error', { status });
  await tick();
  await tick();
  expect(requests).toEqual([call]);
  expect(current().paused).toBe(true);
  expect(current().lastError).toBeTruthy();
  expect(JSON.stringify(current())).not.toContain('private-upstream-error');
  expect(current().issueWatchStatus).toBeUndefined();
  expect(app.tasks.list()).toEqual([]);
  expect(pending()).toMatchObject([{ kind: 'routine', botId, routineId: current().id }]);
});

test('a pre-admission 403 is one actionable plan incident across retries, edits and restart', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  const before = current().issueWatchStatus;
  await tick();
  expect(pending()).toEqual([]);
  respond = () => new Response('private-upstream-error', { status: 403 });
  await Promise.all([tick(), tick()]);
  await tick();
  expect(current().paused).toBe(true);
  const incident = pending();
  expect(incident).toMatchObject([{
    kind: 'routine', id: expect.any(String), botId, routineId: id, summary: expect.stringContaining(plan.name),
    label: expect.stringContaining(issue.number),
  }]);
  expect(incident[0]).not.toHaveProperty('taskId');
  expect(JSON.stringify(incident)).not.toContain('private-upstream-error');
  expect(current().issueWatchStatus?.baseline).toBe(before?.baseline);
  expect(app.workspace.upcomingPlans()).toEqual([]);
  expect(app.tasks.list()).toEqual([]);
  expect(app.store.calls()).toBe(0);
  await app.close();
  await open();
  expect(pending()).toEqual(incident);
  app.workspace.updateRoutine(botId, id, { prompt: '整理最新变化' }, current().revision);
  expect(pending()).toEqual(incident);
  expect(requests).toEqual([call, call, call]);
  app.workspace.deleteRoutine(botId, id, current().revision);
  expect(pending()).toEqual([]);
});

test('a deliberate pause or transient outage never creates an access incident', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  respond = () => new Response('', { status: 503 });
  await tick();
  expect(pending()).toEqual([]);
  app.workspace.setRoutine(botId, id, true);
  await tick();
  expect(pending()).toEqual([]);
  expect(requests).toEqual([call]);
});

async function recovery(status = 403) {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  respond = () => new Response('', { status });
  await tick();
  const api = server = await createHttpServer(app);
  const target = { blockId: pending()[0].id, expectedRevision: current().revision };
  const url = `/api/bots/${botId}/routines/${id}/issue-watch/recover`;
  return (input: object = {}) => api.inject({ method: 'POST', url, payload: { ...target, ...input } });
}

test('a trial read keeps the plan paused and confirmation compares the current state against the last delivery', async () => {
  const recover = await recovery();
  const before = current();
  expect(() => app.workspace.setRoutine(botId, before.id, false, before.revision)).toThrow('试读');
  expect((await recover({ probeId: 'stale' })).statusCode).toBe(409);
  expect((await recover({ appSource: other })).statusCode).toBe(409);
  expect((await recover({ blockId: 'wrong' })).statusCode).toBe(409);
  expect(requests).toHaveLength(2);
  expect((await recover()).statusCode).toBe(409);
  expect(pending()).toHaveLength(1);
  respond = () => Response.json({ ...issue, state: 'progressing' });
  const probe = await recover();
  expect(probe.statusCode, probe.body).toBe(200);
  expect(probe.json()).toMatchObject({ probeId: expect.any(String), state: 'progressing', baseline: 'open', resetBaseline: false });
  expect(probe.body).not.toContain('fixture');
  expect(current()).toEqual(before);
  expect(app.tasks.list()).toEqual([]);
  const { probeId } = probe.json();
  respond = () => Response.json({ ...issue, state: 'closed' });
  const confirmed = await recover({ probeId });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  expect(current()).toMatchObject({ paused: false, issueWatchStatus: { state: 'closed', baseline: 'open' } });
  expect(current().issueBlock).toBeUndefined();
  expect(pending()).toEqual([]);
  expect((await recover({ probeId })).statusCode).toBe(409);
  expect(requests).toEqual(Array(5).fill(call));
  expect(app.tasks.list()).toHaveLength(1);
  const task = app.tasks.get(current().lastTaskId!);
  expect(task.routineExecution?.issueChange).toEqual({ number: issue.number, from: 'open', to: 'closed' });
  expect(task.connectorGrants?.[0].resources).toEqual([source.resource]);
  app.tasks.finish(task.taskId, 'succeeded', '已经关闭');
  expect(current().issueWatchStatus?.baseline).toBe('closed');
  respond = () => new Response('', { status: 403 });
  await tick();
  expect(pending()).toHaveLength(1);
  expect(pending()[0].id).not.toEqual(before.issueBlock?.id);
  expect((await recover({ probeId })).statusCode).toBe(409);
});

test('a stale trial, revoked grant or changed Issue cannot resume the old watch', async () => {
  const recover = await recovery();
  respond = () => Response.json(issue);
  const original = current();
  const stale = (await recover()).json().probeId;
  const { probeId } = (await recover()).json();
  expect((await recover({ probeId: stale })).statusCode).toBe(409);
  expect(requests).toHaveLength(4);
  respond = () => Response.json({ ...issue, id: 999 });
  expect((await recover({ probeId })).statusCode).toBe(409);
  expect((await recover()).statusCode).toBe(409);
  await app.connectors.setGrant(botId, 'gitee', []);
  const count = requests.length;
  expect((await recover()).statusCode).toBe(409);
  expect((await recover({ probeId })).statusCode).toBe(409);
  expect(requests).toHaveLength(count);
  expect(current()).toEqual(original);
  expect(pending()).toHaveLength(1);
  expect(app.tasks.list()).toEqual([]);
});

test.each(['edit', 'revoke', 'delete', 'resubmit'])('a recovery in flight remains bound to the plan and grant on %s', async action => {
  const recover = await recovery();
  respond = () => Response.json(issue);
  const { id, revision } = current();
  const { probeId } = (await recover()).json();
  expect(probeId).toBeTruthy();
  const { entered, release } = holdCheck();
  const restoring = recover({ probeId }).then(result => result);
  await entered;
  try {
    if (action === 'edit') app.workspace.updateRoutine(botId, id, { name: '改名' }, revision);
    if (action === 'revoke') await app.connectors.setGrant(botId, 'gitee', []);
    if (action === 'delete') app.workspace.deleteRoutine(botId, id, revision);
    if (action === 'resubmit') expect((await recover({ probeId })).statusCode).toBe(409);
  } finally {
    release();
  }
  const result = await restoring;
  if (action === 'resubmit') {
    expect(result.statusCode).toBe(200);
    expect(app.tasks.list()).toHaveLength(1);
    return;
  }
  expect(result.statusCode).toBe(409);
  expect(app.tasks.list()).toEqual([]);
  if (action === 'delete') expect(pending()).toEqual([]);
  else {
    expect(current()).toMatchObject({ paused: true, issueWatchStatus: { state: 'open', baseline: 'open' } });
    expect(pending()).toHaveLength(1);
  }
});

test.each([true, false])('reselecting the same repository after login compares only matching identities (same=%s)', async same => {
  const recover = await recovery(401);
  if (!same) login = 'another-fixture';
  await app.connectors.install('gitee', { token: 'test-only' });
  const reselected = { ...source, revision: 2 };
  if (!same) {
    expect((await recover({ appSource: reselected })).statusCode).toBe(409);
    await app.connectors.setGrant(botId, 'gitee', [source.resource]);
  }
  expect((await recover()).statusCode).toBe(409);
  expect(requests).toHaveLength(2);
  respond = () => Response.json({ ...issue, state: 'closed' });
  const probe = await recover({ appSource: reselected });
  expect(probe.statusCode, probe.body).toBe(200);
  expect(probe.json()).toMatchObject({ resetBaseline: !same, state: 'closed', baseline: same ? 'open' : 'closed' });
  expect(current()).toMatchObject({ paused: true, appSource: source, issueWatchStatus: { baseline: 'open' } });
  const { probeId } = probe.json();
  const result = await recover({ probeId });
  expect(result.statusCode, result.body).toBe(200);
  expect(current()).toMatchObject({ paused: false, appSource: reselected, issueWatchStatus: { baseline: same ? 'open' : 'closed' } });
  expect(pending()).toEqual([]);
  expect(app.tasks.list()).toHaveLength(same ? 1 : 0);
});

test('switching accounts flags an active Issue plan without reading as the replacement', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  login = 'different';
  await app.connectors.install('gitee', { token: 'replacement' });
  expect(pending()).toMatchObject([{ kind: 'routine', routineId: id }]);
  expect(current().paused).toBe(true);
  expect(requests).toEqual([call]);
});

function holdCheck() {
  let release!: () => void;
  let enter!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { enter = resolve; });
  respond = async () => {
    enter();
    await waiting;
    return Response.json({ ...issue, state: 'closed' });
  };
  return { entered, release };
}

test.each(['pause', 'edit', 'delete', 'manual', 'close'])('a pending response is ignored after %s', async change => {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  const { entered, release } = holdCheck();
  const pending = tick();
  await entered;
  const closing = change === 'close' ? app.close() : undefined;
  try {
    if (change === 'pause') app.workspace.setRoutine(botId, id, true);
    if (change === 'edit') app.workspace.updateRoutine(botId, id, { name: '已编辑' }, 1);
    if (change === 'delete') app.workspace.deleteRoutine(botId, id, 1);
    if (change === 'manual') {
      const task = app.workspace.runRoutineNow(botId, id, 'manual');
      app.tasks.finish(task.taskId, 'succeeded', '单独运行');
    }
  } finally {
    release();
  }
  await pending;
  if (closing) {
    await closing;
    await open();
  }
  if (change === 'delete') expect(current()).toBeUndefined();
  else expect(current().issueWatchStatus).toMatchObject({ state: 'open', baseline: 'open' });
  expect(app.tasks.list()).toHaveLength(change === 'manual' ? 1 : 0);
});

test('revocation during a check discards the result, and a replacement account needs an explicit watch choice', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  const { entered, release } = holdCheck();
  const pending = tick();
  await entered;
  try {
    await app.connectors.setGrant(botId, 'gitee', [other.resource]);
  } finally {
    release();
  }
  await pending;
  expect(current().paused).toBe(true);
  expect(current().issueWatchStatus?.state).toBe('open');
  expect(() => app.workspace.setRoutine(botId, id, false)).toThrow('授权');
  await app.connectors.install('gitee', { token: 'replacement' });
  await app.connectors.setGrant(botId, 'gitee', [source.resource]);
  const appSource = { ...source, revision: 2 };
  expect(() => app.workspace.updateRoutine(botId, id, { appSource }, current().revision)).toThrow('重新指定');
  app.workspace.updateRoutine(botId, id, { appSource, issueWatch }, current().revision);
  expect(current().issueWatchStatus).toBeUndefined();
  app.workspace.setRoutine(botId, id, false);
  await tick();
  expect(current().issueWatchStatus?.baseline).toBe('closed');
  expect(app.tasks.list()).toEqual([]);
});

test('an interrupted connection change blocks even the first check, without reading another repository', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  app.store.put('connector-change', 'gitee', { kind: 'install', connectionRevision: 1 });
  await expect(app.workspace.checkIssueNow(botId, id, 1)).rejects.toThrow('更新');
  await tick();
  expect(current().paused).toBe(true);
  expect(requests).toEqual([]);
  expect(app.tasks.list()).toEqual([]);
  app.store.remove('connector-change', 'gitee');
  app.workspace.setRoutine(botId, id, false);
  await tick();
  expect(current().issueWatchStatus?.baseline).toBe('open');
});

test('a calendar plan ends after its final check even when it did not run', async () => {
  const { id } = app.workspace.createRoutine(botId, {
    ...plan, schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [0, 1, 2, 3, 4, 5, 6], times: ['09:00'] },
  });
  const until = new Date(due() + 8 * 3_600_000).toISOString().slice(0, 10);
  app.workspace.updateRoutine(botId, id, { until }, 1);
  await tick();
  expect(current().paused).toBe(true);
  expect(current().lastError).toContain('截止日期');
  expect(pending()).toEqual([]);
  expect(current().issueWatchStatus?.baseline).toBe('open');
  expect(app.tasks.list()).toEqual([]);
});

test('an explicit check and the scheduled check cannot race the same plan', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  const { entered, release } = holdCheck();
  const first = app.workspace.checkIssueNow(botId, id, 1);
  await entered;
  try {
    await expect(app.workspace.checkIssueNow(botId, id, 1)).rejects.toThrow('正在核对');
    await tick();
    app.workspace.setRoutine(botId, id, true);
  } finally {
    release();
  }
  await expect(first).rejects.toThrow('变更');
  expect(requests).toEqual([call]);
  expect(current().issueWatchStatus).toBeUndefined();
});

test('an admission rollback saves neither the new observation nor the task, and recovery still processes the change', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  const original = app.store.put.bind(app.store);
  const when = due();
  respond = () => Response.json({ ...issue, state: 'closed' });
  app.store.put = (kind, key, value) => {
    if (kind === 'bot-routine' && (value as BotRoutine).lastTaskId) throw new Error('simulated interrupted cursor write');
    original(kind, key, value);
  };
  try {
    await tick();
  } finally {
    app.store.put = original;
  }
  expect(current().paused).toBe(true);
  expect(current().issueWatchStatus).toMatchObject({ state: 'open', baseline: 'open' });
  expect(due()).toBe(when);
  expect(app.tasks.list()).toEqual([]);
  expect(app.store.db.prepare('SELECT COUNT(*) AS n FROM outbox').get()).toEqual({ n: 0 });
  app.workspace.setRoutine(botId, id, false);
  await tick();
  const taskId = current().lastTaskId!;
  await app.close();
  await open();
  await app.waitForTask(taskId);
  expect(app.tasks.get(taskId).status).toBe('succeeded');
  expect(current().issueWatchStatus).toMatchObject({ state: 'closed', baseline: 'closed' });
  await tick();
  expect(app.tasks.list()).toHaveLength(1);
});

test('only the current watch can consume a completion, even after the user switches away and back', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  respond = () => Response.json({ ...issue, state: 'closed' });
  await tick();
  const taskId = current().lastTaskId!;
  app.workspace.updateRoutine(botId, id, { issueWatch: null }, 1);
  app.workspace.updateRoutine(botId, id, { issueWatch }, 2);
  respond = () => Response.json({ ...issue, state: 'progressing' });
  await app.workspace.checkIssueNow(botId, id, 3);
  app.tasks.finish(taskId, 'succeeded', '旧计划的回复');
  expect(current().issueWatchStatus?.baseline).toBe('progressing');
});

test('a plan-management tool cannot reveal the watched issue or cancel the condition when changing the instructions', async () => {
  const { id } = app.workspace.createRoutine(botId, plan);
  await tick();
  const message = app.tasks.send(botId, '修改跟进问题计划的工作内容', 'edit');
  const injected = { action: 'update' as const, routineId: id, expectedRevision: 1, prompt: '整理进展', issueWatch: null };
  expect(buildModelInput(message)).not.toContain(issue.number);
  const receipt = app.workspace.executeForTask(message.taskId, injected);
  expect(JSON.stringify(receipt)).not.toMatch(/I8ABC|issueWatch/u);
  expect(current().issueWatch).toEqual(issueWatch);
  expect(current().issueWatchStatus?.baseline).toBe('open');
});
