import { afterEach, describe, expect, it, vi } from 'vitest';
import { DelegationService } from '../src/bots/delegation.js';
import type { BotResult, DelegationDependencies, DelegationRecord, DelegationRequest, WorkRun, WorkStore } from '../src/contracts/work.js';

const request = (id = 'child-1', patch: Partial<DelegationRequest> = {}): DelegationRequest => ({
  delegationId: id, parentRunId: 'parent', taskRevision: 1, ownerId: 'owner', projectId: 'project',
  botId: 'bot', roleVersion: 1, skillVersion: 'v1', objective: 'Inspect evidence', acceptanceCriteria: ['Cited answer'],
  inputRefs: ['evidence-1'], evidenceRefs: ['evidence-1'], capabilityScope: ['read_file'], grantRefs: ['grant-1'],
  budgetReservationId: `budget-${id}`, maxRequests: 1, deadlineAt: '2030-01-01T00:00:00.000Z', ...patch,
});
const result = (r: DelegationRequest, patch: Partial<BotResult> = {}): BotResult => ({
  delegationId: r.delegationId, taskRevision: r.taskRevision, status: 'succeeded', summary: 'Read evidence',
  artifactRefs: [], evidenceRefs: ['evidence-1'], findings: [{ text: 'Verified fact', evidenceRefs: ['evidence-1'], kind: 'fact' }],
  uncertainties: [], proposedActions: [], usage: { modelRequests: 1 }, ...patch,
});
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (v: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function fixture() {
  const rows = new Map<string, unknown>();
  const store: WorkStore = { get: <T>(k: string, id: string) => rows.get(`${k}:${id}`) as T | undefined,
    list: <T>(k: string) => [...rows.entries()].filter(([key]) => key.startsWith(`${k}:`)).map(([, v]) => v as T),
    put: (k, id, value) => { rows.set(`${k}:${id}`, structuredClone(value)); }, transaction: fn => fn() };
  const parent: WorkRun = { runId: 'parent', ownerId: 'owner', projectId: 'project', originBotId: 'origin', revision: 1, objective: 'Task', status: 'running', artifactRefs: [] };
  let revoked = false;
  const reserved = new Set<string>();
  const dependencies: DelegationDependencies = { store, currentRun: id => { if (id !== parent.runId) throw new Error('Missing parent'); return parent; },
    bot: () => ({ ownerId: 'owner', status: 'active', profileVersion: 1, capabilityScope: ['read_file'] }),
    authorize: r => { if (r.grantRefs[0] !== 'grant-1' || r.inputRefs.some(id => id !== 'evidence-1')) throw new Error('Unauthorized'); },
    evidence: { read: (id, ctx) => { if (revoked || id !== 'evidence-1') throw new Error('Revoked or missing'); return { evidenceId: id, ownerId: ctx.ownerId, projectId: ctx.projectId, sourceId: 'source', sourceUri: 'file:///source/a.txt', relativePath: 'a.txt', content: 'a', hash: 'hash', readAt: '2026-10-13T00:00:00Z', revoked: false }; } },
    budget: { reserve: r => { reserved.add(r.budgetReservationId); } },
    executor: { execute: async r => result(r), cancel: async () => {} }, now: () => new Date('2026-10-13T00:00:00Z') };
  return { dependencies, store, parent, reserved, revoke: () => { revoked = true; }, service: () => new DelegationService(dependencies) };
}
afterEach(() => vi.useRealTimers());

describe('bounded durable delegation', () => {
  it('persists and replays the same child once, rejecting changed payload', async () => {
    const f = fixture(); let executions = 0; f.dependencies.executor.execute = async r => { executions++; return result(r); };
    const service = f.service(); const r = request(); const first = await service.execute(r);
    expect(first.status).toBe('succeeded'); expect(await f.service().execute(r)).toEqual(first); expect(executions).toBe(1); expect(f.reserved.size).toBe(1);
    await expect(service.execute(request('child-1', { objective: 'Changed' }))).rejects.toThrow(/conflict/i);
  });
  it('suppresses simultaneous replay and strips extra payload before executor', async () => {
    const f = fixture(); const pending = deferred<BotResult>(); let executions = 0; let received: unknown;
    f.dependencies.executor.execute = async r => { executions++; received = r; return pending.promise; };
    const service = f.service(); const r = { ...request(), secret: 'never send' }; const p1 = service.execute(r); const p2 = service.execute(r);
    await vi.waitFor(() => expect(executions).toBe(1)); pending.resolve(result(r)); expect(await p1).toEqual(await p2); expect(received).not.toHaveProperty('secret');
  });
  it.each([
    { delegationId: '' }, { taskRevision: 1.2 }, { roleVersion: 2 }, { ownerId: 'intruder' }, { projectId: 'foreign' },
    { maxRequests: -1 }, { delegationId: 'parent' }, { deadlineAt: 'nonsense' }, { capabilityScope: ['write'] }, { inputRefs: ['foreign-input'] }, { grantRefs: [] },
  ])('rejects invalid request before reserving or executing: %j', async patch => {
    const f = fixture(); let calls = 0; f.dependencies.executor.execute = async r => { calls++; return result(r); };
    await expect(f.service().execute(request('child-1', patch))).rejects.toThrow(); expect(calls).toBe(0); expect(f.reserved.size).toBe(0);
  });
  it('rejects recursive parent delegation', async () => {
    const f = fixture(); f.store.put('delegation', 'ancestor', { request: request('parent'), state: 'running', fingerprint: 'x' });
    await expect(f.service().execute(request())).rejects.toThrow(/recursive|child/i);
  });
  it('validates request and returned evidence including revocation during execution', async () => {
    const f = fixture(); f.dependencies.executor.execute = async r => { f.revoke(); return result(r); };
    const answer = await f.service().execute(request()); expect(answer.status).toBe('failed'); expect(answer.findings).toEqual([]); expect(answer.summary).toMatch(/evidence|revoked/i);
  });
  it.each([
    { status: 'magic' }, { delegationId: 'other' }, { taskRevision: 2 }, { usage: { modelRequests: 1.2 } },
    { status: { toString: (): string => 'succeeded' } }, { usage: { modelRequests: 2 } },
    { findings: [{ text: 'Uncited fact', evidenceRefs: [], kind: 'fact' }] }, { evidenceRefs: ['unknown'] },
  ])('does not accept malformed child result: %j', async patch => {
    const f = fixture(); f.dependencies.executor.execute = async r => ({ ...result(r), ...patch });
    expect((await f.service().execute(request())).status).toBe('failed');
  });
  it('retains successful siblings when another child fails', async () => {
    const f = fixture(); f.dependencies.executor.execute = async r => { if (r.delegationId === 'child-2') throw new Error('Child failed'); return result(r); };
    const summary = await f.service().executeMany([request(), request('child-2')]);
    expect(summary.status).toBe('partial'); expect(summary.results.map(r => r.status)).toEqual(['succeeded', 'failed']);
  });
  it('rejects batches exceeding two or mixing parents/revisions before any execution', async () => {
    const f = fixture(); const service = f.service();
    await expect(service.executeMany([request(), request('child-2'), request('child-3')])).rejects.toThrow();
    await expect(service.executeMany([request(), request('child-2', { taskRevision: 2 })])).rejects.toThrow(); expect(f.reserved.size).toBe(0);
  });
  it('limits live executor calls globally and cancels running and queued children', async () => {
    const f = fixture(); const pending = deferred<BotResult>(); let calls = 0; const canceled: string[] = [];
    f.dependencies.executor.execute = async () => { calls++; return pending.promise; }; f.dependencies.executor.cancel = async id => { canceled.push(id); };
    const service = f.service(); const ps = [request(), request('child-2'), request('child-3')].map(r => service.execute(r));
    await vi.waitFor(() => expect(calls).toBe(2)); await service.cancel('parent');
    expect((await Promise.all(ps)).map(r => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled']); expect(new Set(canceled)).toEqual(new Set(['child-1', 'child-2', 'child-3']));
    expect(f.store.list<DelegationRecord>('delegation').every(r => r.result?.status === 'cancelled')).toBe(true);
    pending.resolve(result(request()));
  });
  it('cancellation wins when child completion is already queued in the same tick', async () => {
    const f = fixture(); const pending = deferred<BotResult>(); f.dependencies.executor.execute = () => pending.promise;
    const service = f.service(); const p = service.execute(request()); await vi.waitFor(() => expect(f.store.list<DelegationRecord>('delegation')).toHaveLength(1));
    pending.resolve(result(request())); await service.cancel('parent'); expect((await p).status).toBe('cancelled');
    expect((await service.execute(request())).status).toBe('cancelled');
  });
  it('deadline wins at exact boundary even if successful completion resolves first', async () => {
    const f = fixture(); let now = new Date('2026-10-13T00:00:00Z'); f.dependencies.now = () => now;
    const pending = deferred<BotResult>(); f.dependencies.executor.execute = () => pending.promise;
    const r = request('child-1', { deadlineAt: '2026-10-13T00:00:01Z' }); const p = f.service().execute(r);
    await vi.waitFor(() => expect(f.store.list<DelegationRecord>('delegation')).toHaveLength(1));
    now = new Date(r.deadlineAt); pending.resolve(result(r)); expect((await p).status).toBe('cancelled');
  });
  it('deadline aborts an unresponsive child and invokes executor cancellation', async () => {
    vi.useFakeTimers(); const f = fixture(); let canceled = 0; f.dependencies.now = () => new Date(); vi.setSystemTime(new Date('2026-10-13T00:00:00Z'));
    f.dependencies.executor.execute = () => new Promise(() => {}); f.dependencies.executor.cancel = async () => { canceled++; };
    const p = f.service().execute(request('child-1', { deadlineAt: '2026-10-13T00:00:01Z' }));
    await vi.advanceTimersByTimeAsync(1000); expect((await p).status).toBe('cancelled'); expect(canceled).toBe(1);
  });
  it('recovers interrupted running children with stable ID without reserving twice', async () => {
    const f = fixture(); const pending = deferred<BotResult>(); f.dependencies.executor.execute = () => pending.promise;
    void f.service().execute(request()); await vi.waitFor(() => expect(f.reserved.size).toBe(1)); let received = '';
    f.dependencies.executor.execute = async r => { received = r.delegationId; return result(r); };
    const recovered = await f.service().recover(); expect(received).toBe('child-1'); expect(recovered.results[0].status).toBe('succeeded'); expect(f.reserved.size).toBe(1);
    pending.resolve(result(request()));
  });
  it('excludes results that become historical during execution from current aggregation', async () => {
    const f = fixture(); f.dependencies.executor.execute = async r => { f.parent.revision = 2; return result(r); };
    const summary = await f.service().executeMany([request()]); expect(summary.results).toEqual([]); expect(summary.historicalResults).toHaveLength(1);
    expect(f.store.get<DelegationRecord>('delegation', 'child-1')?.historical).toBe(true);
  });
  it('does not start a child of a cancelled parent', async () => {
    const f = fixture(); f.parent.status = 'cancelled';
    await expect(f.service().execute(request())).rejects.toThrow(/parent/i); expect(f.reserved.size).toBe(0);
  });
  it('rejects revoked request evidence before reserving', async () => {
    const f = fixture(); f.revoke(); await expect(f.service().execute(request())).rejects.toThrow(/revoked/i); expect(f.reserved.size).toBe(0);
  });
  it('rechecks evidence on saved-result replay without calling the child', async () => {
    const f = fixture(); let calls = 0; f.dependencies.executor.execute = async r => { calls++; return result(r); };
    const service = f.service(); await service.execute(request()); f.revoke();
    expect((await service.execute(request())).status).toBe('failed'); expect(calls).toBe(1);
  });
  it('retains old successful results only as history on recovery', async () => {
    const f = fixture(); const service = f.service(); await service.execute(request()); f.parent.revision = 2;
    const summary = await f.service().recover(); expect(summary.results).toEqual([]); expect(summary.historicalResults[0].status).toBe('succeeded');
  });
  it('holds a concurrency permit until a cancelled executor actually stops', async () => {
    const f = fixture(); const pending = deferred<BotResult>(); let calls = 0;
    f.dependencies.executor.execute = async () => { calls++; return pending.promise; };
    const service = f.service(); const p1 = service.execute(request()); const p2 = service.execute(request('child-2'));
    await vi.waitFor(() => expect(calls).toBe(2)); await service.cancel('parent'); await Promise.all([p1, p2]);
    const p3 = service.execute(request('child-3')); await new Promise(resolve => setTimeout(resolve, 10)); expect(calls).toBe(2);
    await service.cancel('parent'); expect((await p3).status).toBe('cancelled'); pending.resolve(result(request()));
  });

  it('allows a no-resource child with no grants', async () => {
    const f = fixture(); f.dependencies.authorize = () => {};
    f.dependencies.executor.execute = async r => result(r, { evidenceRefs: [], findings: [] });
    const r = request('no-tools', { capabilityScope: [], inputRefs: [], evidenceRefs: [], grantRefs: [] });
    expect((await f.service().execute(r)).status).toBe('succeeded');
  });
  it('executeMany replays old settled results as history', async () => {
    const f = fixture(); const service = f.service(); await service.execute(request()); f.parent.revision = 2;
    const summary = await service.executeMany([request()]); expect(summary.results).toEqual([]); expect(summary.historicalResults[0].status).toBe('succeeded');
  });
  it('preserves the role snapshot on replay and completion after bot version/archive changes', async () => {
    const f = fixture(); let changed = false;
    f.dependencies.bot = () => ({ ownerId: 'owner', status: changed ? 'archived' : 'active', profileVersion: changed ? 2 : 1, capabilityScope: ['read_file'] });
    f.dependencies.executor.execute = async r => { changed = true; return result(r); };
    const service = f.service(); expect((await service.execute(request())).status).toBe('succeeded'); expect((await service.execute(request())).status).toBe('succeeded');
  });

  it('rejects unassigned evidence even when the evidence reader authorizes its source/project', async () => {
    const f = fixture(); const read = f.dependencies.evidence.read;
    f.dependencies.evidence.read = (id, context) => ({ ...read('evidence-1', context), evidenceId: id });
    f.dependencies.executor.execute = async r => result(r, { evidenceRefs: ['same-source-unassigned'], findings: [{ text: 'Other fact', evidenceRefs: ['same-source-unassigned'], kind: 'fact' }] });
    const answer = await f.service().execute(request()); expect(answer.status).toBe('failed'); expect(answer.findings).toEqual([]); expect(answer.summary).toMatch(/assigned|scope/i);
  });

  it('suspends callers without cancelling durable children or settling records, then recovers', async () => {
    const f = fixture(); const pending = deferred<BotResult>(); let calls = 0; let cancelled = 0; let reservations = 0;
    f.dependencies.executor.execute = async () => { calls++; return pending.promise; };
    f.dependencies.executor.cancel = async () => { cancelled++; };
    const reserve = f.dependencies.budget.reserve; f.dependencies.budget.reserve = r => { reservations++; reserve(r); };
    const service = f.service(); const caller = service.execute(request()); await vi.waitFor(() => expect(calls).toBe(1));
    const before = f.store.get<DelegationRecord>('delegation', 'child-1'); await service.suspend();
    const interrupted = await caller; expect(interrupted.status).toBe('cancelled'); expect(interrupted.summary).toMatch(/shutdown|interrupted/i);
    expect(f.store.get<DelegationRecord>('delegation', 'child-1')).toEqual(before); expect(cancelled).toBe(0);
    await expect(service.execute(request('child-2'))).rejects.toThrow(/suspend|shutdown/i);
    f.dependencies.executor.execute = async r => result(r); const recovered = await f.service().recover();
    expect(recovered.results[0].delegationId).toBe('child-1'); expect(recovered.results[0].status).toBe('succeeded'); expect(reservations).toBe(1);
    pending.resolve(result(request()));
  });
  it('suspension clears deadline timers without triggering deadline cancellation', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-13T00:00:00Z')); const f = fixture(); f.dependencies.now = () => new Date();
    let cancelled = 0; f.dependencies.executor.execute = () => new Promise(() => {}); f.dependencies.executor.cancel = async () => { cancelled++; };
    const service = f.service(); const caller = service.execute(request('child-1', { deadlineAt: '2026-10-13T00:00:01Z' }));
    await vi.advanceTimersByTimeAsync(0); await service.suspend(); expect((await caller).status).toBe('cancelled');
    expect(vi.getTimerCount()).toBe(0); await vi.advanceTimersByTimeAsync(2000); expect(cancelled).toBe(0);
    expect(f.store.get<DelegationRecord>('delegation', 'child-1')?.state).toBe('running');
  });

  it('suspends queued admission as well as active callers without changing durable records', async () => {
    const f = fixture(); const pending = deferred<BotResult>(); let calls = 0; const signals: AbortSignal[] = [];
    f.dependencies.executor.execute = async (_r, signal) => { calls++; signals.push(signal); return pending.promise; };
    const service = f.service(); const callers = [request(), request('child-2'), request('child-3')].map(r => service.execute(r));
    await vi.waitFor(() => expect(calls).toBe(2)); const before = f.store.list<DelegationRecord>('delegation');
    await service.suspend(); expect((await Promise.all(callers)).every(r => r.status === 'cancelled')).toBe(true);
    expect(signals.map(signal => signal.reason)).toEqual(['Host shutdown', 'Host shutdown']); expect(calls).toBe(2);
    expect(f.store.list<DelegationRecord>('delegation')).toEqual(before); pending.resolve(result(request()));
  });

});
