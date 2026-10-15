import { createHash } from 'node:crypto';
import type { BotResult, DelegationDependencies, DelegationRecord, DelegationRequest, DelegationSummary, WorkContext } from '../contracts/work.js';

const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > 100_000) throw new Error(`Invalid ${name}`);
  return value;
};
const id = (value: unknown, name: string): string => {
  const v = text(value, name);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(v)) throw new Error(`Invalid ${name}`);
  return v;
};
const integer = (value: unknown, name: string, min = 0): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new Error(`Invalid ${name}`);
  return value;
};
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
  return value as Record<string, unknown>;
};
const strings = (value: unknown, name: string, identifiers = false): string[] => {
  if (!Array.isArray(value) || value.length > 1000) throw new Error(`Invalid ${name}`);
  return value.map(v => identifiers ? id(v, name) : text(v, name));
};
function parseRequest(value: unknown): DelegationRequest {
  const r = object(value);
  const deadlineAt = text(r.deadlineAt, 'deadlineAt');
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(deadlineAt) || !Number.isFinite(Date.parse(deadlineAt))) throw new Error('Invalid deadlineAt');
  return {
    delegationId: id(r.delegationId, 'delegationId'), parentRunId: id(r.parentRunId, 'parentRunId'), taskRevision: integer(r.taskRevision, 'taskRevision', 1),
    ownerId: id(r.ownerId, 'ownerId'), projectId: id(r.projectId, 'projectId'), botId: id(r.botId, 'botId'), roleVersion: integer(r.roleVersion, 'roleVersion', 1),
    skillVersion: text(r.skillVersion, 'skillVersion'), objective: text(r.objective, 'objective'), acceptanceCriteria: strings(r.acceptanceCriteria, 'acceptanceCriteria'),
    inputRefs: strings(r.inputRefs, 'inputRefs', true), evidenceRefs: strings(r.evidenceRefs, 'evidenceRefs', true),
    capabilityScope: strings(r.capabilityScope, 'capabilityScope', true), grantRefs: strings(r.grantRefs, 'grantRefs', true),
    budgetReservationId: id(r.budgetReservationId, 'budgetReservationId'), maxRequests: integer(r.maxRequests, 'maxRequests', 1), deadlineAt,
  };
}
const fingerprint = (r: DelegationRequest): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');
function parseResult(value: unknown, request: DelegationRequest): BotResult {
  const r = object(value);
  if (typeof r.status !== 'string' || !['succeeded', 'partial', 'failed', 'cancelled'].includes(r.status)) throw new Error('Invalid result status');
  if (r.delegationId !== request.delegationId || r.taskRevision !== request.taskRevision) throw new Error('Result identity/revision mismatch');
  if (!Array.isArray(r.findings)) throw new Error('Invalid findings');
  const evidenceRefs = strings(r.evidenceRefs, 'result evidenceRefs', true);
  const assignedRefs = new Set([...request.inputRefs, ...request.evidenceRefs]);
  if (evidenceRefs.some(ref => !assignedRefs.has(ref))) throw new Error('Result evidence outside assigned input scope');
  const findings: BotResult['findings'] = r.findings.map(item => {
    const finding = object(item);
    if (finding.kind !== 'fact' && finding.kind !== 'suggestion') throw new Error('Invalid finding kind');
    const refs = strings(finding.evidenceRefs, 'finding evidenceRefs', true);
    if (finding.kind === 'fact' && refs.length === 0) throw new Error('Fact requires evidence');
    if (refs.some(ref => !evidenceRefs.includes(ref))) throw new Error('Finding evidence absent from result');
    return { text: text(finding.text, 'finding text'), evidenceRefs: refs, kind: finding.kind };
  });
  const usage = object(r.usage);
  const modelRequests = integer(usage.modelRequests, 'modelRequests');
  if (modelRequests > request.maxRequests) throw new Error('Child exceeded reserved budget');
  return {
    delegationId: request.delegationId, taskRevision: request.taskRevision, status: r.status as BotResult['status'], summary: text(r.summary, 'summary'),
    artifactRefs: strings(r.artifactRefs, 'artifactRefs', true), evidenceRefs, findings,
    uncertainties: strings(r.uncertainties, 'uncertainties'), proposedActions: strings(r.proposedActions, 'proposedActions'),
    usage: { modelRequests, ...(usage.inputTokens === undefined ? {} : { inputTokens: integer(usage.inputTokens, 'inputTokens') }),
      ...(usage.outputTokens === undefined ? {} : { outputTokens: integer(usage.outputTokens, 'outputTokens') }) },
  };
}
interface Active { controller: AbortController; promise: Promise<BotResult> }

/** One service owns its executor concurrency; BudgetPort owns persistent parent-wide reservations. */
export class DelegationService {
  private readonly active = new Map<string, Active>();
  private readonly waiters: (() => void)[] = [];
  private executing = 0;
  private suspended = false;
  constructor(private readonly dependencies: DelegationDependencies) {}

  async execute(value: DelegationRequest): Promise<BotResult> {
    this.assertOpen();
    const request = parseRequest(value);
    const hash = fingerprint(request);
    const previous = this.dependencies.store.get<DelegationRecord>('delegation', request.delegationId);
    if (previous && previous.fingerprint !== hash) throw new Error('Delegation ID payload conflict');
    const active = this.active.get(request.delegationId);
    if (active) return structuredClone(await active.promise);
    if (previous?.state === 'settled' && previous.result) {
      this.validateContext(request, false);
      const saved = parseResult(previous.result, request);
      try { this.validateEvidence(request, [...request.evidenceRefs, ...saved.evidenceRefs]); }
      catch (error) { return this.failure(request, error); }
      this.markHistorical(request);
      return structuredClone(saved);
    }
    this.validateContext(request, true);
    this.validateEvidence(request, request.evidenceRefs);
    // Reservation and record creation are one store transaction; interrupted records never re-reserve.
    this.dependencies.store.transaction(() => {
      if (!previous) {
        this.dependencies.budget.reserve(request);
        this.dependencies.store.put('delegation', request.delegationId, { request, fingerprint: hash, state: 'running' } satisfies DelegationRecord);
      }
    });
    const controller = new AbortController();
    // Start on a microtask so the in-flight entry exists before the executor is entered.
    const promise = Promise.resolve().then(() => this.run(request, controller));
    this.active.set(request.delegationId, { controller, promise });
    try { return structuredClone(await promise); }
    finally { if (this.active.get(request.delegationId)?.promise === promise) this.active.delete(request.delegationId); }
  }

  async executeMany(values: DelegationRequest[]): Promise<DelegationSummary> {
    this.assertOpen();
    if (!Array.isArray(values) || values.length > 2) throw new Error('At most two delegations per batch');
    const requests = values.map(parseRequest);
    if (requests.some(r => r.parentRunId !== requests[0]?.parentRunId || r.taskRevision !== requests[0]?.taskRevision)) throw new Error('Batch parent/revision mismatch');
    if (new Set(requests.map(r => r.delegationId)).size !== requests.length) throw new Error('Duplicate batch delegation');
    // Check all requests before starting any side effects.
    for (const r of requests) {
      const saved = this.dependencies.store.get<DelegationRecord>('delegation', r.delegationId);
      if (saved && saved.fingerprint !== fingerprint(r)) throw new Error('Delegation ID payload conflict');
      this.validateContext(r, saved?.state !== 'settled'); this.validateEvidence(r, r.evidenceRefs);
    }
    const results = await Promise.all(requests.map(r => this.execute(r).catch(error => this.failure(r, error))));
    return this.summary(results);
  }

  async cancel(parentRunId: string): Promise<void> {
    this.assertOpen();
    id(parentRunId, 'parentRunId');
    const calls: Promise<void>[] = [];
    for (const record of this.dependencies.store.list<DelegationRecord>('delegation')) {
      if (record.request.parentRunId !== parentRunId || record.state !== 'running') continue;
      this.active.get(record.request.delegationId)?.controller.abort('Parent cancelled');
      this.settle(record.request, this.cancelled(record.request, 'Parent cancelled'));
      // Include persisted interrupted children as well as locally running/queued children.
      calls.push(Promise.resolve().then(() => this.dependencies.executor.cancel(record.request.delegationId)));
    }
    await Promise.all(calls);
  }

  async recover(): Promise<DelegationSummary> {
    this.assertOpen();
    const records = this.dependencies.store.list<DelegationRecord>('delegation');
    const results = await Promise.all(records.map(async record => {
      const request = parseRequest(record.request);
      if (record.fingerprint !== fingerprint(request)) throw new Error('Corrupt delegation fingerprint');
      const historical = this.isHistorical(request);
      if (historical) {
        const answer = record.result ? parseResult(record.result, request) : this.failure(request, new Error('Parent revision changed before recovery'));
        this.settle(request, answer);
        return answer;
      }
      try { return await this.execute(request); }
      catch (error) { const answer = this.failure(request, error); this.settle(request, answer); return answer; }
    }));
    return this.summary(results);
  }

  /** Pause local callers; the runtime owner closes its host and recovery resumes durable children. */
  async suspend(): Promise<void> {
    this.suspended = true;
    const callers = [...this.active.values()];
    for (const caller of callers) caller.controller.abort('Host shutdown');
    await Promise.allSettled(callers.map(caller => caller.promise));
  }

  private assertOpen(): void { if (this.suspended) throw new Error('Delegation service suspended for host shutdown'); }
  private now(): number { return (this.dependencies.now?.() ?? new Date()).getTime(); }
  private context(r: DelegationRequest): WorkContext {
    return { ownerId: r.ownerId, projectId: r.projectId, runId: r.parentRunId, botId: r.botId, taskRevision: r.taskRevision, grantRefs: [...r.grantRefs] };
  }
  private validateContext(r: DelegationRequest, current: boolean): void {
    if (r.delegationId === r.parentRunId) throw new Error('Recursive self delegation forbidden');
    const parent = this.dependencies.currentRun(r.parentRunId);
    if (current && (parent.status === 'cancelled' || parent.status === 'failed' || parent.status === 'succeeded')) throw new Error('Parent no longer accepts child work');
    if (!parent || parent.runId !== r.parentRunId || parent.ownerId !== r.ownerId || parent.projectId !== r.projectId) throw new Error('Parent owner/project mismatch');
    if (current && parent.revision !== r.taskRevision) throw new Error('Parent revision mismatch');
    if (this.dependencies.store.list<DelegationRecord>('delegation').some(record => record.request.delegationId === r.parentRunId)) throw new Error('Recursive child delegation forbidden');
    const bot = this.dependencies.bot(r.botId);
    if (!bot || bot.ownerId !== r.ownerId || (current && (bot.status !== 'active' || bot.profileVersion !== r.roleVersion))) throw new Error('Inactive bot or role version/owner mismatch');
    if (r.capabilityScope.some(scope => !bot.capabilityScope.includes(scope))) throw new Error('Bot capability scope mismatch');
    if (r.grantRefs.length === 0 && (r.capabilityScope.length > 0 || r.inputRefs.length > 0 || r.evidenceRefs.length > 0)) throw new Error('Grant references required');
    this.dependencies.authorize(structuredClone(r));
  }
  private validateEvidence(r: DelegationRequest, refs: string[]): void {
    for (const ref of new Set(refs)) {
      const record = this.dependencies.evidence.read(ref, this.context(r));
      if (!record || record.evidenceId !== ref || record.ownerId !== r.ownerId || record.projectId !== r.projectId || record.revoked) throw new Error('Invalid or revoked evidence');
    }
  }
  private isHistorical(r: DelegationRequest): boolean {
    const parent = this.dependencies.currentRun(r.parentRunId);
    return parent.revision !== r.taskRevision || parent.ownerId !== r.ownerId || parent.projectId !== r.projectId;
  }
  private markHistorical(r: DelegationRequest): void {
    const record = this.dependencies.store.get<DelegationRecord>('delegation', r.delegationId);
    if (record) this.dependencies.store.put('delegation', r.delegationId, { ...record, historical: this.isHistorical(r) });
  }
  private failure(r: DelegationRequest, error: unknown): BotResult {
    return { delegationId: r.delegationId, taskRevision: r.taskRevision, status: 'failed', summary: `Delegation blocked: ${error instanceof Error ? error.message : 'Child execution failed'}`,
      artifactRefs: [], evidenceRefs: [], findings: [], uncertainties: ['Child output was not accepted; zero reported usage does not refund or measure the persistent reservation'], proposedActions: [], usage: { modelRequests: 0 } };
  }
  private cancelled(r: DelegationRequest, reason: string): BotResult {
    return { ...this.failure(r, new Error(reason)), status: 'cancelled', summary: reason, uncertainties: ['Child may have consumed its reserved budget before cancellation'] };
  }
  private settle(r: DelegationRequest, result: BotResult): BotResult {
    if (this.suspended) return { ...this.cancelled(r, 'Host shutdown interrupted local caller; durable child remains running for recovery'), uncertainties: ['Host suspension is not child cancellation or completion; reservation and running record are preserved'] };
    return this.dependencies.store.transaction(() => {
      const record = this.dependencies.store.get<DelegationRecord>('delegation', r.delegationId);
      // An already persisted cancellation wins over a late completion/recovery callback.
      if (record?.result?.status === 'cancelled') return record.result;
      this.dependencies.store.put('delegation', r.delegationId, { request: r, fingerprint: fingerprint(r), state: 'settled', result, historical: this.isHistorical(r) } satisfies DelegationRecord);
      return result;
    });
  }
  private async acquire(signal: AbortSignal): Promise<() => void> {
    while (this.executing >= 2) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(new Error('Cancelled while queued')); };
        const cleanup = () => { signal.removeEventListener('abort', abort); const index = this.waiters.indexOf(wake); if (index >= 0) this.waiters.splice(index, 1); };
        this.waiters.push(wake); signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    }
    if (signal.aborted) throw new Error('Cancelled');
    this.executing++;
    let released = false;
    return () => { if (released) return; released = true; this.executing--; this.waiters.shift()?.(); };
  }
  private async run(r: DelegationRequest, controller: AbortController): Promise<BotResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let removeAbort = () => {};
    const deadline = Date.parse(r.deadlineAt);
    const expire = () => {
      if (this.suspended) return;
      controller.abort('Deadline expired');
      this.settle(r, this.cancelled(r, 'Deadline expired'));
      void Promise.resolve().then(() => { if (!this.suspended) return this.dependencies.executor.cancel(r.delegationId); }).catch(() => {});
    };
    // setTimeout's maximum delay is 2^31-1; re-arm long deadlines instead of overflowing.
    const arm = () => { if (this.suspended) return; const remaining = deadline - this.now(); if (remaining <= 0) expire(); else { timer = setTimeout(arm, Math.min(remaining, 2_147_483_647)); timer.unref?.(); } };
    arm();
    try {
      const release = await this.acquire(controller.signal);
      if (controller.signal.aborted || this.now() >= deadline) { release(); return this.settle(r, this.cancelled(r, 'Deadline expired or parent cancelled')); }
      // Check grants and evidence again after waiting in the queue.
      try { this.validateContext(r, true); this.validateEvidence(r, r.evidenceRefs); }
      catch (error) { release(); throw error; }
      const abort = new Promise<never>((_, reject) => {
        const handler = () => reject(new Error('Cancelled'));
        controller.signal.addEventListener('abort', handler, { once: true });
        removeAbort = () => controller.signal.removeEventListener('abort', handler);
      });
      // Retain the concurrency permit until the real call stops, even when its caller is cancelled.
      const execution = Promise.resolve().then(() => this.dependencies.executor.execute(structuredClone(r), controller.signal)).finally(release);
      const output = await Promise.race([execution, abort]);
      if (controller.signal.aborted || this.now() >= deadline) {
        if (!controller.signal.aborted) expire();
        return this.settle(r, this.cancelled(r, 'Deadline expired or parent cancelled'));
      }
      const answer = parseResult(output, r);
      this.validateContext(r, false);
      this.validateEvidence(r, [...r.evidenceRefs, ...answer.evidenceRefs]);
      return this.settle(r, answer);
    } catch (error) {
      return this.settle(r, controller.signal.aborted || this.now() >= deadline ? this.cancelled(r, String(controller.signal.reason ?? 'Deadline expired')) : this.failure(r, error));
    } finally { if (timer) clearTimeout(timer); removeAbort(); }
  }
  private summary(results: BotResult[]): DelegationSummary {
    const current: BotResult[] = []; const historicalResults: BotResult[] = [];
    for (const result of results) {
      const record = this.dependencies.store.get<DelegationRecord>('delegation', result.delegationId);
      const historical = record ? this.isHistorical(record.request) : false;
      if (record) this.markHistorical(record.request);
      (historical ? historicalResults : current).push(result);
    }
    const status: BotResult['status'] = current.length === 0 ? 'failed' : current.every(r => r.status === 'succeeded') ? 'succeeded'
      : current.every(r => r.status === 'cancelled') ? 'cancelled' : current.some(r => r.status === 'succeeded' || r.status === 'partial') ? 'partial' : 'failed';
    return { status, results: current, historicalResults };
  }
}
