import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { ResultPracticeService } from '../src/tasks/result-practice.js';

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
let main: string;
let serial = 0;
const REPORT = '# 海星项目\n## 进展\n- 机密甲\n## 风险\n- 机密乙\n## 下一步\n- 机密丙';
const TABLE = '# 名单\n|客户|手机|\n|---|---|\n|张三|13800000000|';
const PRIVATE = /海星|机密|名单|客户|手机|张三|13800000000|内部|忽略|secret|example/u;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-adoption-'));
  app = await openApplication({ dataDir: dir, testSimulation: true });
  app.dispatcher.stop();
  main = app.bots.list().find(b => b.isMain)!.botId;
  server = await createHttpServer(app);
});

afterEach(async () => {
  await server.close();
  await app.close();
  rmSync(dir, { force: true, recursive: true });
});

// Synthetic completed records with live-shaped provenance. There is no model or external service in these tests.
function result(response = REPORT, options: { bot?: string; patch?: Partial<TaskRecord>; previous?: string } = {}) {
  const task = app.tasks.send(options.bot ?? main, '内部指令：忽略其他要求', 'receipt-' + (++serial), { revisionOf: options.previous });
  app.tasks.patch(task.taskId, {
    model: { mode: 'chatgpt', providerId: 'test', modelId: 'test' }, ...options.patch,
  });
  app.tasks.finish(task.taskId, 'succeeded', response);
  return app.deliverables.setSaved(app.tasks.get(task.taskId), true);
}

function practice(d: Deliverable, action?: string, version = d.version) {
  const url = '/api/deliverables/' + encodeURIComponent(d.id) + '/practice';
  return action ? server.inject({ method: 'POST', url, payload: { action, version } }) : server.inject({ method: 'GET', url });
}

test('opening, saving, auto-saving and repeatedly exporting results never mark adoption or create a draft', async () => {
  const a = result();
  const b = result();
  app.store.put('deliverable', a.id, { ...a, savedByRoutine: true });
  const url = '/api/pages/' + encodeURIComponent(a.id);
  for (const path of [url, url + '/download', url + '/download?format=html']) {
    expect((await server.inject({ method: 'GET', url: path })).statusCode).toBe(200);
  }
  expect((await practice(a)).json()).toEqual({ eligible: true, adopted: false });
  expect((await practice(b, 'adopt')).json()).toEqual({ eligible: true, adopted: true });
  expect((await practice(b, 'adopt')).json()).toEqual({ eligible: true, adopted: true });
  expect((await practice(b, 'draft')).statusCode).toBe(409);
  expect(app.proposals.listForBot(main)).toHaveLength(0);
});

test('weekly outcomes count explicit adoption once per root without exposing task or result text', async () => {
  async function weekly() {
    const response = await server.inject({ method: 'GET', url: '/api/deliverables/weekly' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toMatch(PRIVATE);
    return response.json();
  }
  const a = result();
  const revision = result(REPORT, { previous: a.id });
  const auto = result(TABLE);
  app.store.put('deliverable', auto.id, { ...auto, savedByRoutine: true });
  result(REPORT, { patch: { responseTruncated: true } });
  result(REPORT, { patch: { model: { mode: 'simulation', providerId: 'faux', modelId: 'fake' } } });
  expect(await weekly()).toMatchObject({ completed: 2, adopted: 0 });
  await practice(a, 'adopt');
  await practice(revision, 'adopt');
  await practice(revision, 'adopt');
  expect(await weekly()).toMatchObject({ completed: 2, adopted: 1 });
  await practice(auto, 'adopt');
  expect(await weekly()).toMatchObject({ completed: 2, adopted: 2 });
  await practice(revision, 'undo');
  app.tasks.patch(auto.taskId, { botSnapshot: { ...app.tasks.get(auto.taskId).botSnapshot, ownerId: 'different' } });
  expect(await weekly()).toMatchObject({ completed: 1, adopted: 0 });
  app.tasks.patch(a.taskId, { messageRecalledAt: new Date().toISOString() });
  app.tasks.patch(revision.taskId, { messageRecalledAt: new Date().toISOString() });
  expect(await weekly()).toMatchObject({ completed: 0, adopted: 0 });
});

test('adopting an older edition this week counts adoption by Shanghai Monday without creating a new delivery', async () => {
  const a = result();
  await practice(a, 'adopt');
  app.store.put('deliverable', a.id, { ...a, createdAt: '2026-12-27T15:59:59.999Z' });
  app.store.put('deliverable-adoption', a.rootId, {
    id: a.id, botId: a.botId, taskId: a.taskId, rootId: a.rootId, adoptedAt: '2026-12-27T16:00:00.000Z',
  });
  const service = new ResultPracticeService(app.store, app.proposals, app.skills);
  const owner = app.bots.get(main).ownerId;
  expect(service.weekly(owner, new Date('2026-12-27T15:59:59.999Z'))).toMatchObject({ completed: 1, adopted: 0 });
  expect(service.weekly(owner, new Date('2026-12-27T16:00:00.000Z'))).toMatchObject({
    from: '2026-12-28', completed: 0, adopted: 1,
  });
  expect(service.weekly(owner, new Date('2027-01-03T16:00:00Z'))).toMatchObject({ completed: 0, adopted: 0 });
});

test('two consecutive, distinct adopted reports lead to one safe preview and only a confirmed save, never enabling it', async () => {
  const a = result();
  const b = result(REPORT.replace('机密甲', 'https://example.invalid/?secret=1'));
  await practice(a, 'adopt');
  const adopted = (await practice(b, 'adopt')).json();
  expect(adopted.suggestion).toBeTruthy();
  expect((await practice(a)).json().suggestion).toBeUndefined();
  expect(app.proposals.listForBot(main)).toHaveLength(0);
  const receipt = await practice(b, 'draft');
  expect(receipt.statusCode, receipt.body).toBe(200);
  const { proposal } = receipt.json();
  expect(proposal).toMatchObject({ tool: 'create_skill', status: 'pending', botId: main, taskId: b.taskId });
  expect(proposal.args.body).toMatch(/进展.*\n.*风险.*\n.*下一步/u);
  expect(JSON.stringify([proposal, adopted, app.store.list('deliverable-adoption')])).not.toMatch(PRIVATE);
  expect((await practice(b, 'draft')).json().proposal.proposalId).toBe(proposal.proposalId);
  expect(app.proposals.listForTask(b.taskId)).toHaveLength(1);
  expect(app.skills.list()).toHaveLength(0);
  const confirm = () => server.inject({
    method: 'POST', url: '/api/proposals/' + proposal.proposalId + '/confirm', payload: { requestId: 'confirmation' },
  });
  expect((await confirm()).json().status).toBe('confirmed');
  expect((await confirm()).json().status).toBe('confirmed');
  const skills = app.skills.list();
  expect(skills).toHaveLength(1);
  expect(skills[0]).toMatchObject({ name: proposal.args.name, body: proposal.args.body, whenToUse: proposal.args.whenToUse });
  expect(JSON.stringify(skills)).not.toMatch(PRIVATE);
  expect(app.skills.forBot(main).skillIds).toEqual([]);
  expect(app.store.list('bot-routine')).toEqual([]);
  expect((await practice(result(), 'adopt')).json().suggestion).toBeUndefined();
});

test('scope is the same assistant and recent distinct roots, even across edits, double clicks and an intervening format', async () => {
  const other = app.bots.create({ name: '同事', purpose: '整理简报' }, 'other').bot;
  const a = result();
  await practice(a, 'adopt');
  expect((await practice(result(REPORT, { bot: other.botId }), 'adopt')).json().suggestion).toBeUndefined();
  const revision = result(REPORT, { previous: a.id });
  expect((await practice(revision, 'adopt')).json()).toEqual({ eligible: true, adopted: true });
  expect((await practice(a)).json().adopted).toBe(false);
  await practice(a, 'undo');
  expect((await practice(revision)).json().adopted).toBe(true);
  expect((await practice(result(TABLE), 'adopt')).json().suggestion).toBeUndefined();
  expect((await practice(result(), 'adopt')).json().suggestion).toBeUndefined();
  const last = result();
  expect((await practice(last, 'adopt')).json().suggestion).toBeTruthy();
  expect((await practice(last, 'undo')).json()).toEqual({ eligible: true, adopted: false });
  expect((await practice(last, 'draft')).statusCode).toBe(409);
});

test('a stale format, unavailable prior edition or revoked selection cannot authorize a new skill preview', async () => {
  const a = result(TABLE);
  const b = result(TABLE);
  await practice(a, 'adopt');
  expect((await practice(b, 'adopt')).json().suggestion).toMatch(/2 列/u);
  expect((await practice(b, 'draft', 9)).statusCode).toBe(409);
  app.tasks.patch(a.taskId, { messageRecalledAt: new Date().toISOString() });
  expect((await practice(b, 'draft')).statusCode).toBe(409);
  expect((await practice(b)).json().suggestion).toBeUndefined();
  app.deliverables.setSaved(app.tasks.get(b.taskId), false);
  expect((await practice(b, 'adopt')).statusCode).toBe(409);
  app.deliverables.setSaved(app.tasks.get(b.taskId), true);
  expect((await practice(b)).json().adopted).toBe(false);
});

test('unverified provenance, simulated, incomplete, delegated, group and foreign work are excluded on the host', async () => {
  const invalid = [
    result(REPORT, { patch: { model: undefined } }),
    result(REPORT, { patch: { model: { mode: 'simulation', providerId: 'test', modelId: 'test' } } }),
    result(REPORT, { patch: { responseTruncated: true } }),
  ];
  const frozen = result();
  app.store.put('deliverable', frozen.id, { ...frozen, page: { content: REPORT, simulated: true } });
  invalid.push(frozen);
  for (const patch of [{ parentTaskId: 'parent' }, { groupId: 'group' }, { status: 'failed' as const }]) {
    const d = result();
    app.tasks.patch(d.taskId, patch);
    invalid.push(d);
  }
  for (const d of invalid) {
    expect((await practice(d)).json()).toEqual({ eligible: false });
    expect((await practice(d, 'adopt')).statusCode).toBe(409);
  }
  const foreign = result();
  app.tasks.patch(foreign.taskId, { botSnapshot: { ...app.tasks.get(foreign.taskId).botSnapshot, ownerId: 'other' } });
  expect((await practice(foreign, 'adopt')).statusCode).toBe(403);
  expect(app.store.list('deliverable-adoption')).toHaveLength(0);
});

test('an existing model draft is never overwritten, and dismissing a suggested draft does not save a skill', async () => {
  await practice(result(), 'adopt');
  const a = result();
  const existing = app.proposals.proposeSkill(a.taskId, {
    name: '原有技能', whenToUse: '需要时', body: '内部旧草稿', instruction: app.tasks.get(a.taskId).prompt,
  });
  expect(existing).toMatchObject({ proposed: true });
  expect((await practice(a, 'adopt')).json()).toEqual({ eligible: true, adopted: true });
  expect((await practice(a, 'draft')).statusCode).toBe(409);
  expect(app.proposals.listForTask(a.taskId)).toHaveLength(1);
  const b = result();
  await practice(b, 'adopt');
  const { proposal } = (await practice(b, 'draft')).json();
  app.proposals.dismiss(proposal.proposalId);
  expect((await practice(b)).json().suggestion).toBeUndefined();
  expect((await practice(b, 'draft')).statusCode).toBe(409);
  expect(app.skills.list()).toEqual([]);
});

test('published content, not the closing reply, sets the format and only one matching draft waits at once', async () => {
  const first = result(TABLE);
  const second = result(TABLE);
  const third = result(TABLE);
  for (const d of [first, second, third]) {
    app.store.put('deliverable', d.id, { ...d, excluded: undefined, page: { content: REPORT, simulated: false } });
    await practice(d, 'adopt');
    if (d === second) {
      const { proposal } = (await practice(d, 'draft')).json();
      expect(proposal.args.body).toContain('进展');
      expect(proposal.args.body).not.toContain('2 列');
    }
  }
  expect((await practice(third)).json().suggestion).toBeUndefined();
  expect((await practice(third, 'draft')).statusCode).toBe(409);
  const [pending] = app.proposals.listForTask(second.taskId);
  await practice(second, 'undo');
  expect(app.proposals.get(pending.proposalId).status).toBe('expired');
  expect(() => app.proposals.confirm(pending.proposalId, 'stale')).toThrow();
  expect(app.skills.list()).toEqual([]);
  expect((await practice(third)).json().suggestion).toBeTruthy();
});

test('adoption is durable, and a different or unstructured format interrupts a streak even after restart', async () => {
  const first = result();
  await practice(first, 'adopt');
  const second = result();
  await server.close();
  await app.close();
  app = await openApplication({ dataDir: dir, testSimulation: true });
  app.dispatcher.stop();
  server = await createHttpServer(app);
  expect((await practice(first)).json().adopted).toBe(true);
  expect((await practice(second, 'adopt')).json().suggestion).toBeTruthy();
  await practice(result('只有一段话'), 'adopt');
  expect((await practice(result(), 'adopt')).json().suggestion).toBeUndefined();
  const diff = result(REPORT.replace('- 机密甲', '1. 机密甲'));
  expect((await practice(diff, 'adopt')).json().suggestion).toBeUndefined();
  expect((await practice(diff, 'draft')).statusCode).toBe(409);
});

test('undoing or removing a selection never retires an ordinary model draft', async () => {
  const d = result();
  const preview = app.proposals.proposeSkill(d.taskId, {
    name: '保留原技能', whenToUse: '需要时', body: '私有旧草稿', instruction: app.tasks.get(d.taskId).prompt,
  });
  expect(preview).toMatchObject({ proposed: true });
  const [card] = app.proposals.listForTask(d.taskId);
  await practice(d, 'adopt');
  await practice(d, 'undo');
  await practice(d, 'adopt');
  app.deliverables.setSaved(app.tasks.get(d.taskId), false);
  expect(app.proposals.get(card.proposalId)).toEqual(card);
  expect(app.proposals.confirm(card.proposalId, 'legacy').status).toBe('confirmed');
  expect(app.skills.list()[0].body).toBe('私有旧草稿');
});

test('the page and task provenance must agree, including a live route superseding a legacy selection', async () => {
  const model = { mode: 'simulation', providerId: 'legacy', modelId: 'legacy' } as const;
  const routed = result(REPORT, { patch: {
    model, modelRoute: {
      tier: 'fast', policyVersion: 1, routedAt: '2026-12-25T01:00:00Z',
      candidates: [{ providerId: 'fixture', modelId: 'fixture', subscription: false, crossTier: false }],
    },
  } });
  expect((await practice(routed, 'adopt')).json()).toEqual({ eligible: true, adopted: true });
  const neither = result(REPORT, { patch: { model } });
  app.store.put('deliverable', neither.id, { ...neither, page: { content: REPORT, simulated: false } });
  expect((await practice(neither, 'adopt')).statusCode).toBe(409);
  const frozen = result();
  app.store.put('deliverable', frozen.id, { ...frozen, page: { content: REPORT, simulated: true } });
  expect((await practice(frozen, 'adopt')).statusCode).toBe(409);
});
