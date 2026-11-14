import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { TaskRecord } from '../src/contracts/domain.js';

const fixtures: { dir: string; app: Application; server: Awaited<ReturnType<typeof createHttpServer>> }[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.server.close();
    await fixture.app.close();
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-result-selection-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);
  fixtures.push({ dir, app, server });
  const bot = app.bots.list().find(value => value.isMain)!;
  function finished(id: string, response = '一句有价值的结论', patch: Partial<TaskRecord> = {}) {
    const task = app.tasks.send(bot.botId, '测试成果', id);
    app.tasks.finish(task.taskId, 'succeeded', response);
    app.tasks.patch(task.taskId, patch);
    return app.tasks.get(task.taskId);
  }
  return { dir, app, server, bot, finished };
}

test('users save short replies, exclude them reversibly, and preserve version provenance', async () => {
  const { app, server, finished } = await setup();
  const task = finished('short');
  const saved = await server.inject({ method: 'POST', url: `/api/tasks/${task.taskId}/deliverable`, payload: { saved: true } });
  expect(saved.statusCode).toBe(200);
  const first = saved.json().deliverable;
  expect(first).toMatchObject({ taskId: task.taskId, version: 1 });
  const hidden = await server.inject({ method: 'POST', url: `/api/tasks/${task.taskId}/deliverable`, payload: { saved: false } });
  expect(hidden.json().deliverable.excluded).toBe(true);
  app.deliverables.backfill([task]);
  expect(app.deliverables.list()).toEqual([]);
  expect(app.deliverables.forTask(task.taskId)?.id).toBe(first.id);
  expect(app.deliverables.versions(first.id)).toHaveLength(1);
  const revision = app.tasks.send(task.botId, '继续修改', 'revision', { revisionOf: first.id });
  app.tasks.finish(revision.taskId, 'succeeded', '# 修订后的成果');
  const next = app.deliverables.forTask(revision.taskId)!;
  expect(next).toMatchObject({ previousId: first.id, rootId: first.id, version: 2 });
  const restored = app.deliverables.setSaved(task, true);
  expect(restored.id).toBe(first.id);
  expect(app.deliverables.list()).toHaveLength(2);
  const detail = await server.inject({ method: 'GET', url: `/api/deliverables/${encodeURIComponent(first.id)}` });
  expect(detail.json()).toMatchObject({ response: task.response, versions: [{ id: first.id }, { id: next.id }] });
});

test('excluded automatic results remain excluded after host restart and backfill', async () => {
  const fixture = await setup();
  const task = fixture.finished('restart', '# 可保存的成果');
  fixture.app.deliverables.setSaved(task, false);
  await fixture.server.close();
  await fixture.app.close();
  const app = await openApplication({ dataDir: fixture.dir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);
  Object.assign(fixtures[fixtures.length - 1], { app, server });
  expect(app.deliverables.list()).toEqual([]);
  expect(app.deliverables.forTask(task.taskId)?.excluded).toBe(true);
});

test('manual saving rejects unfinished, recalled, summary, delegation and plan replies', async () => {
  const { app, finished } = await setup();
  const patches: Partial<TaskRecord>[] = [
    { status: 'running' }, { messageRecalledAt: new Date().toISOString() }, { origin: 'summary' },
    { origin: 'delegation' }, { routineResult: { action: 'create', summary: '已保存计划' } }, { response: '   ' },
  ];
  for (const [index, patch] of patches.entries()) {
    expect(() => app.deliverables.setSaved(finished(`invalid-${index}`, '内容', patch), true))
      .toThrow('仅能保存已完成的普通回复为成果');
  }
});

test('result APIs reject foreign owners and do not expose them in listings or version metadata', async () => {
  const { app, server, finished } = await setup();
  const task = finished('foreign', '# 他人的成果');
  const deliverable = app.deliverables.forTask(task.taskId)!;
  app.store.put('task', task.taskId, { ...task, botSnapshot: { ...task.botSnapshot, ownerId: 'foreign' } });
  const save = await server.inject({ method: 'POST', url: `/api/tasks/${task.taskId}/deliverable`, payload: { saved: false } });
  expect(save.statusCode).toBe(403);
  const detail = await server.inject({ method: 'GET', url: `/api/deliverables/${encodeURIComponent(deliverable.id)}` });
  expect(detail.statusCode).toBe(403);
  const listing = await server.inject({ method: 'GET', url: '/api/deliverables' });
  expect(listing.json().deliverables).toEqual([]);
  const ownTask = finished('own', '# 本人的成果');
  const own = app.deliverables.forTask(ownTask.taskId)!;
  app.store.put('deliverable', deliverable.id, { ...deliverable, rootId: own.rootId, version: 2 });
  const ownDetail = await server.inject({ method: 'GET', url: `/api/deliverables/${encodeURIComponent(own.id)}` });
  expect(ownDetail.json().versions.map((value: { id: string }) => value.id)).toEqual([own.id]);
  app.store.put('deliverable', own.id, { ...own, botId: 'unrelated-bot' });
  const mismatched = await server.inject({ method: 'GET', url: `/api/deliverables/${encodeURIComponent(own.id)}` });
  expect(mismatched.statusCode).toBe(404);
});

test('bot and Shanghai-day filters run before the result limit; invalid calendar ranges are rejected', async () => {
  const { app, server, bot, finished } = await setup();
  const wanted = finished('wanted', '# 查找目标');
  app.deliverables.setSaved(wanted, true);
  const original = app.deliverables.forTask(wanted.taskId)!;
  // A fixed instant (Shanghai 2026-10-20 00:00): patch() stamps updatedAt with the real clock, so it cannot be used here.
  app.store.put('deliverable', original.id, { ...original, createdAt: '2026-10-19T16:00:00.000Z' });
  const otherBot = app.bots.create({ name: '其他助手', purpose: '过滤验收' }, 'filter-bot').bot;
  for (let index = 0; index < 55; index++) {
    const task = app.tasks.send(otherBot.botId, '其他成果', `noise-${index}`);
    app.tasks.finish(task.taskId, 'succeeded', '# 查找目标');
    const result = app.deliverables.forTask(task.taskId)!;
    app.store.put('deliverable', result.id, { ...result, createdAt: '2026-10-21T00:00:00.000Z' });
  }
  const list = await server.inject({
    method: 'GET', url: `/api/deliverables?botId=${bot.botId}&from=2026-10-20&to=2026-10-20&q=${encodeURIComponent('目标')}`,
  });
  expect(list.json().deliverables.map((value: { id: string }) => value.id)).toEqual([original.id]);
  for (const range of ['from=2026-02-30', 'from=2026-10-21&to=2026-10-20', 'to=oops']) {
    expect((await server.inject({ method: 'GET', url: `/api/deliverables?${range}` })).statusCode).toBe(400);
  }
});

test('saved selection finds an older saved reply behind more than fifty newer candidates', async () => {
  const { app, server, finished } = await setup();
  const task = finished('old-saved', '# 已保存的结论');
  const saved = app.deliverables.setSaved(task, true);
  app.store.put('deliverable', saved.id, { ...saved, createdAt: '2026-10-20T00:00:00.000Z' });
  for (let index = 0; index < 55; index++) {
    const candidate = finished(`candidate-${index}`, '# 自动候选');
    const result = app.deliverables.forTask(candidate.taskId)!;
    app.store.put('deliverable', result.id, { ...result, createdAt: '2026-10-21T00:00:00.000Z' });
  }
  const mixed = await server.inject({ method: 'GET', url: '/api/deliverables' });
  expect(mixed.json().deliverables).toHaveLength(50);
  expect(mixed.json().deliverables.some((value: { id: string }) => value.id === saved.id)).toBe(false);
  const selected = await server.inject({ method: 'GET', url: '/api/deliverables?selection=saved' });
  expect(selected.statusCode).toBe(200);
  expect(selected.json().deliverables.map((value: { id: string }) => value.id)).toEqual([saved.id]);
  const candidates = await server.inject({ method: 'GET', url: '/api/deliverables?selection=candidate' });
  expect(candidates.statusCode).toBe(200);
  expect(candidates.json().deliverables).toHaveLength(50);
  expect(candidates.json().deliverables.every((value: { excluded?: boolean }) => value.excluded === undefined)).toBe(true);
});

test('selection composes with search, assistant, Shanghai days, ownership and explicit exclusion', async () => {
  const { app, server, bot, finished } = await setup();
  const wanted = new Map<string, string>();
  for (const selection of ['saved', 'candidate'] as const) {
    const task = finished(`wanted-${selection}`, '# 共同标题');
    const result = selection === 'saved' ? app.deliverables.setSaved(task, true) : app.deliverables.forTask(task.taskId)!;
    app.store.put('deliverable', result.id, { ...result, createdAt: '2026-10-19T16:00:00.000Z' });
    wanted.set(selection, result.id);
    const foreign = finished(`foreign-${selection}`, '# 共同标题');
    if (selection === 'saved') app.deliverables.setSaved(foreign, true);
    app.store.put('task', foreign.taskId, { ...foreign, botSnapshot: { ...foreign.botSnapshot, ownerId: 'someone-else' } });
    const outside = finished(`outside-${selection}`, '# 共同标题');
    const outsideResult = selection === 'saved'
      ? app.deliverables.setSaved(outside, true) : app.deliverables.forTask(outside.taskId)!;
    app.store.put('deliverable', outsideResult.id, { ...outsideResult, createdAt: '2026-10-20T16:00:00.000Z' });
  }
  const excluded = finished('excluded', '# 共同标题');
  app.deliverables.setSaved(excluded, false);
  const other = app.bots.create({ name: '另一个助手', purpose: '筛选验收' }, 'other-selection').bot;
  const otherTask = app.tasks.send(other.botId, '成果', 'other-result');
  app.tasks.finish(otherTask.taskId, 'succeeded', '# 共同标题');
  app.deliverables.setSaved(app.tasks.get(otherTask.taskId), true);
  const unrelated = finished('unrelated', '# 不匹配的标题');
  app.deliverables.setSaved(unrelated, true);
  for (const selection of ['saved', 'candidate']) {
    const params = new URLSearchParams({ selection, q: '共同', botId: bot.botId, from: '2026-10-20', to: '2026-10-20' });
    const response = await server.inject({ method: 'GET', url: `/api/deliverables?${params}` });
    expect(response.statusCode).toBe(200);
    expect(response.json().deliverables.map((value: { id: string }) => value.id)).toEqual([wanted.get(selection)]);
    const all = await server.inject({ method: 'GET', url: `/api/deliverables?selection=${selection}` });
    expect(all.json().deliverables.every((value: { taskId: string }) => {
      const task = app.tasks.get(value.taskId);
      return task.botSnapshot.ownerId === bot.ownerId && task.taskId !== excluded.taskId;
    })).toBe(true);
  }
  for (const selection of ['all', 'false', 'saved,candidate', '']) {
    const invalid = await server.inject({ method: 'GET', url: `/api/deliverables?selection=${selection}` });
    expect(invalid.statusCode).toBe(400);
  }
});
