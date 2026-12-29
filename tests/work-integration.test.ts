import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openWorkApplication } from '../src/app/work-application.js';
import type { MeetingExtraction } from '../src/contracts/work.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

it('reads authorized notes, executes two durable Faux children and publishes an evidence-grounded artifact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-work-integration-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source'); await mkdir(source);
  await writeFile(join(source, 'notes.txt'), '会议决定：评估本地资料权限。\n行动项：整理权限方案。\n', 'utf8');
  let app = await openWorkApplication({ dataDir: join(dir, 'data'), delayMs: 1, testSimulation: true });
  let opened = true; cleanup.push(async () => { if (opened) await app.close(); });
  const main = app.base.bots.list().find(b => b.isMain)!;
  const a = app.base.bots.create({ name: '来源核对', purpose: '核对会议来源' }, 'source-bot').bot;
  const b = app.base.bots.create({ name: '行动核对', purpose: '核对缺失责任人与期限' }, 'action-bot').bot;
  app.registerSource({ sourceId: 'notes', projectId: 'inbox', root: source });
  for (const bot of [main, a, b]) app.grantSource({ grantId: `grant-${bot.botId}`, botId: bot.botId, projectId: 'inbox', sourceIds: ['notes'], expiresAt: '2030-01-01T00:00:00Z' });
  app.createRun({ runId: 'meeting', originBotId: main.botId, projectId: 'inbox', objective: '检查会议行动项' });
  const context = app.context('meeting', main.botId, [`grant-${main.botId}`]);
  app.registerInvocation('read-notes', context);
  const read = await app.gateway.invoke('local-files.read', { sourceId: 'notes', relativePath: 'notes.txt' }, 'read-notes');
  const requests = [a, b].map((bot, index) => app.delegationRequest({ delegationId: `child-${index}`, parentRunId: 'meeting', botId: bot.botId,
    objective: bot.purpose, evidenceRefs: read.evidenceRefs, grantRefs: [`grant-${bot.botId}`], maxRequests: 6 }));
  const queued = new Set<string>();
  const unsubscribe = app.base.store.onEvent(events => {
    for (const event of events) {
      if (event.type === 'task.updated' && event.data.status === 'queued' && event.taskId) queued.add(event.taskId);
    }
  });
  const summary = await app.delegations.executeMany(requests);
  unsubscribe();
  expect(queued.size).toBe(2);
  expect(summary.results).toHaveLength(2);
  expect(summary.status).toBe('partial'); // Faux output is explicitly insufficient for real specialist acceptance.
  expect(summary.results.every(r => r.summary.includes('模拟'))).toBe(true);
  expect(app.base.tasks.list().every(t => t.history.length === 0)).toBe(true);
  expect(app.budget.reserved('meeting')).toBe(12);
  const calls = app.base.metrics().modelRequests; expect(calls).toBeGreaterThan(0);
  expect(app.delegationRequest({ delegationId: 'child-0', parentRunId: 'meeting', botId: a.botId, objective: a.purpose, evidenceRefs: read.evidenceRefs, grantRefs: [`grant-${a.botId}`], maxRequests: 6 })).toEqual(requests[0]);
  expect(app.base.metrics().maxConcurrentRequests).toBeLessThanOrEqual(2);
  const extraction: MeetingExtraction = { title: '会议行动核对（提供内容验证）', timezone: 'Asia/Shanghai',
    summary: [{ text: '评估本地资料权限', kind: 'fact', evidenceRefs: read.evidenceRefs }],
    actions: [{ text: '整理权限方案', owner: null, dueAt: null, originalDue: null, evidenceRefs: read.evidenceRefs, uncertainties: ['责任人待核', '期限待核'] }],
    conflicts: [], uncertainties: ['模拟子任务不代表真实分析'] };
  const artifact = await app.publishMeeting(context, extraction);
  expect((await readFile(artifact.path, 'utf8'))).toContain('待核');
  expect(app.runs.run('meeting')).toMatchObject({ status: 'partial', artifactRefs: [artifact.artifactId] });
  await app.close(); opened = false;
  app = await openWorkApplication({ dataDir: join(dir, 'data'), delayMs: 1, testSimulation: true }); opened = true;
  const replay = await app.delegations.executeMany(requests);
  expect(replay.results).toHaveLength(2); expect(app.base.metrics().modelRequests).toBe(calls);
  expect(await app.artifacts.inspect(artifact.artifactId)).toEqual(artifact);
  app.evidence.revokeSource('notes');
  expect(() => app.evidence.read(read.evidenceRefs[0], context)).toThrow();
  await expect(app.publishMeeting(context, extraction)).rejects.toThrow();
});

it('gracefully suspends a running child and recovers its stable identity in a new host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-work-suspend-')); cleanup.push(() => rm(dir, { recursive: true, force: true }));
  let app = await openWorkApplication({ dataDir: dir, delayMs: 300, testSimulation: true }); let opened = true;
  cleanup.push(async () => { if (opened) await app.close(); });
  const main = app.base.bots.list().find(b => b.isMain)!;
  const bot = app.base.bots.create({ name: '停机恢复', purpose: '停机验收' }, 'suspend-bot').bot;
  app.createRun({ runId: 'suspend', originBotId: main.botId, projectId: 'inbox', objective: '停机恢复' });
  const request = app.delegationRequest({ delegationId: 'suspend-child', parentRunId: 'suspend', botId: bot.botId, objective: '模拟工作' });
  const running = app.delegations.execute(request);
  const deadline = Date.now() + 5000;
  while (!app.base.tasks.list().some(t => t.phase.includes('可重启恢复')) && Date.now() < deadline) await delay(10);
  expect(app.base.tasks.list()).toHaveLength(1);
  await app.close(); opened = false; await running;
  app = await openWorkApplication({ dataDir: dir, delayMs: 1, testSimulation: true }); opened = true;
  const recovery = await app.recover();
  expect(recovery.children.results[0].status).toBe('partial');
  expect(app.base.tasks.list()).toHaveLength(1); expect(await app.base.runtime.mappingCount()).toBe(1);
  expect(app.base.tasks.chat(bot.botId).filter(m => m.taskId && m.role === 'assistant')).toHaveLength(1);
  expect(app.budget.reserved('suspend')).toBe(6);
});

it('never publishes an old revision and keeps completed child results only as history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-work-revision-')); cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const app = await openWorkApplication({ dataDir: dir, delayMs: 1, testSimulation: true }); cleanup.push(() => app.close());
  const main = app.base.bots.list().find(b => b.isMain)!;
  const bot = app.base.bots.create({ name: '核对', purpose: '核对' }, 'bot').bot;
  app.createRun({ runId: 'revision', originBotId: main.botId, projectId: 'inbox', objective: '旧目标' });
  const request = app.delegationRequest({ delegationId: 'old-child', parentRunId: 'revision', botId: bot.botId, objective: '核对', maxRequests: 6 });
  await app.delegations.execute(request);
  const oldContext = app.context('revision', main.botId, []);
  app.runs.revise('revision', 1, '新目标');
  const replay = await app.delegations.executeMany([request]);
  expect(replay.results).toHaveLength(0); expect(replay.historicalResults).toHaveLength(1);
  await expect(app.publishMeeting(oldContext, { title: '旧', timezone: 'Asia/Shanghai', summary: [], actions: [], conflicts: [], uncertainties: [] })).rejects.toThrow(/版本/);
  expect(app.runs.run('revision').artifactRefs).toEqual([]);
});

it('preserves one child result when the other exhausts its reserved model budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-work-partial-')); cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const app = await openWorkApplication({ dataDir: dir, delayMs: 1, testSimulation: true }); cleanup.push(() => app.close());
  const main = app.base.bots.list().find(b => b.isMain)!;
  const bots = ['充足预算', '预算耗尽'].map(name => app.base.bots.create({ name, purpose: '合成失败路径验收' }, name).bot);
  app.createRun({ runId: 'failure', originBotId: main.botId, projectId: 'inbox', objective: '部分失败验收' });
  const summary = await app.delegations.executeMany(bots.map((bot, i) => app.delegationRequest({ delegationId: `failure-${i}`, parentRunId: 'failure', botId: bot.botId, objective: '模拟工作', maxRequests: i === 0 ? 6 : 1 })));
  expect(summary.status).toBe('partial'); expect(summary.results.map(r => r.status)).toEqual(['partial', 'failed']);
  expect(summary.results[0].summary).toContain('模拟'); expect(summary.results[1].usage.modelRequests).toBe(1);
  expect(app.budget.reserved('failure')).toBe(7);
});

it('propagates parent cancellation into both Pi children and prevents late publication', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-work-cancel-')); cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const app = await openWorkApplication({ dataDir: dir, delayMs: 1500, testSimulation: true }); cleanup.push(() => app.close());
  const main = app.base.bots.list().find(b => b.isMain)!;
  const bots = ['取消一', '取消二'].map(name => app.base.bots.create({ name, purpose: '取消验收' }, name).bot);
  app.createRun({ runId: 'cancel', originBotId: main.botId, projectId: 'inbox', objective: '取消两个执行中任务' });
  const context = app.context('cancel', main.botId, []);
  const work = app.delegations.executeMany(bots.map((bot, i) => app.delegationRequest({ delegationId: `cancel-${i}`, parentRunId: 'cancel', botId: bot.botId, objective: '模拟工作' })));
  const deadline = Date.now() + 5000;
  while (app.base.tasks.list().filter(t => t.phase.includes('可重启恢复')).length < 2 && Date.now() < deadline) await delay(10);
  expect(app.base.tasks.list().filter(t => t.status === 'running')).toHaveLength(2);
  await app.cancelRun('cancel');
  expect((await work).results.every(r => r.status === 'cancelled')).toBe(true);
  expect(app.base.tasks.list().every(t => t.status === 'cancelled')).toBe(true);
  expect(app.runs.run('cancel').status).toBe('cancelled'); expect(app.budget.reserved('cancel')).toBe(12);
  await expect(app.publishMeeting(context, { title: '取消成果', timezone: 'Asia/Shanghai', summary: [], actions: [], conflicts: [], uncertainties: [] })).rejects.toThrow(/取消/);
});
