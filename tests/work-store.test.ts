import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { WorkDatabase, WorkRepository, SharedWorkBudget, WorkArtifactRepository } from '../src/storage/work-store.js';
import type { ArtifactRecord, DelegationRequest } from '../src/contracts/work.js';
import { BotService } from '../src/bots/service.js';
import { ScopedTaskAdmission } from '../src/tasks/work-admission.js';

const dirs: string[] = []; const stores: ProductStore[] = [];
afterEach(() => { stores.splice(0).forEach(s => s.close()); dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })); });
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-work-store-')); dirs.push(dir);
  const store = new WorkDatabase(join(dir, 'work.sqlite')); stores.push(store);
  const repository = new WorkRepository(store);
  repository.createRun({ runId: 'parent', ownerId: 'owner', projectId: 'project', originBotId: 'main', objective: 'Prepare meeting' });
  return { store, repository, dir };
}
function request(id: string, amount = 6): DelegationRequest {
  return { delegationId: id, parentRunId: 'parent', taskRevision: 1, ownerId: 'owner', projectId: 'project',
    botId: 'specialist', roleVersion: 1, skillVersion: 'none', objective: 'Review', acceptanceCriteria: ['Review'],
    inputRefs: [], evidenceRefs: [], capabilityScope: [], grantRefs: [], budgetReservationId: `budget:${id}`,
    maxRequests: amount, deadlineAt: '2030-01-01T00:00:00Z' };
}
describe('shared work persistence', () => {
  it('atomically admits a child with its reserved limit and no prior Bot conversation', () => {
    const { store } = setup(); const bots = new BotService(store);
    const bot = bots.create({ name: 'Scoped', purpose: 'Review' }, 'scoped-bot').bot;
    store.message(bot.botId, 'user', 'Unassigned private history');
    const admission = new ScopedTaskAdmission(store, bots, 1);
    const input = { ...request('scoped', 4), botId: bot.botId, ownerId: bot.ownerId };
    const task = admission.submit(input, 'Only assigned evidence');
    expect(task.history).toEqual([]); expect(task.maxRequests).toBe(4);
    expect(admission.submit(input, 'Only assigned evidence').taskId).toBe(task.taskId);
    expect(store.list('task')).toHaveLength(1);
    expect(store.db.prepare('SELECT * FROM outbox').all()).toHaveLength(1);
    expect(store.chat(bot.botId).filter(m => m.taskId === task.taskId && m.role === 'user')).toHaveLength(1);
  });
  it('never exposes an outbox or child input if admission transaction fails', () => {
    const { store } = setup(); const bots = new BotService(store);
    const bot = bots.create({ name: 'Scoped', purpose: 'Review' }, 'scoped-bot').bot;
    const original = store.message.bind(store);
    store.message = (botId, role, content, taskId) => { original(botId, role, content, taskId); throw new Error('disk failure'); };
    expect(() => new ScopedTaskAdmission(store, bots, 1).submit({ ...request('atomic', 4), botId: bot.botId, ownerId: bot.ownerId }, 'Only assigned evidence')).toThrow('disk failure');
    expect(store.list('task')).toHaveLength(0); expect(store.db.prepare('SELECT * FROM outbox').all()).toHaveLength(0);
    expect(store.chat(bot.botId).filter(m => m.role === 'user')).toHaveLength(0);
  });
  it('rolls back a nested budget reservation together with a failed delegation write', () => {
    const { store, repository } = setup(); const budget = new SharedWorkBudget(store, id => repository.run(id));
    expect(() => store.transaction(() => { budget.reserve(request('nested')); throw new Error('delegation write failed'); })).toThrow('delegation write failed');
    expect(budget.reserved('parent')).toBe(0);
  });
  it('reserves a parent budget once and keeps interrupted reservations after reopening', () => {
    const { store, repository, dir } = setup(); const budget = new SharedWorkBudget(store, id => repository.run(id));
    budget.reserve(request('a')); budget.reserve(request('a')); budget.reserve(request('b'));
    expect(() => budget.reserve(request('c', 1))).toThrow(/预算/);
    store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = new ProductStore(join(dir, 'work.sqlite')); stores.push(reopened);
    expect(new SharedWorkBudget(reopened, id => new WorkRepository(reopened).run(id)).reserved('parent')).toBe(12);
    expect(() => new SharedWorkBudget(reopened, id => new WorkRepository(reopened).run(id)).reserve(request('c', 1))).toThrow(/预算/);
  });
  it('rejects reservation identity reuse with changed allocation', () => {
    const { store, repository } = setup(); const budget = new SharedWorkBudget(store, id => repository.run(id));
    budget.reserve(request('a', 4)); expect(() => budget.reserve(request('a', 5))).toThrow(/冲突/);
  });
  it('commits artifact and parent terminal state together, rejecting old revisions', () => {
    const { store, repository } = setup(); const artifacts = new WorkArtifactRepository(store, repository);
    const record: ArtifactRecord = { artifactId: 'artifact', runId: 'parent', revision: 1, ownerId: 'owner',
      projectId: 'project', path: '/tmp/result.md', hash: 'hash', evidenceRefs: [], createdAt: '2026-10-13T00:00:00Z' };
    artifacts.commit(record); expect(repository.run('parent')).toMatchObject({ status: 'succeeded', artifactRefs: ['artifact'] });
    repository.revise('parent', 1, 'Updated goal');
    expect(() => artifacts.commit({ ...record, artifactId: 'old' })).toThrow(/版本/);
    expect(artifacts.get('old')).toBeUndefined(); expect(repository.run('parent').artifactRefs).toEqual([]);
    expect(artifacts.get('artifact')).toEqual(record);
  });
  it('rolls back artifact registration if parent update fails', () => {
    const { store, repository } = setup(); const artifacts = new WorkArtifactRepository(store, repository);
    const original = store.put.bind(store);
    store.put = (kind, id, value) => { if (kind === 'work-run') throw new Error('disk failure'); original(kind, id, value); };
    expect(() => artifacts.commit({ artifactId: 'a', runId: 'parent', revision: 1, ownerId: 'owner', projectId: 'project',
      path: '/tmp/a', hash: 'hash', evidenceRefs: [], createdAt: 'now' })).toThrow('disk failure');
    expect(artifacts.get('a')).toBeUndefined(); expect(repository.run('parent').status).toBe('queued');
  });
});
