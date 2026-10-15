import type { ArtifactRecord, ArtifactRepository, BudgetPort, DelegationRequest, WorkRun, WorkStore } from '../contracts/work.js';
import { AppError, text } from '../contracts/domain.js';
import { ProductStore } from './product-store.js';

/** Extensions share synchronous transactions via SQLite savepoints, without changing the P0 store. */
export class WorkDatabase extends ProductStore {
  private depth = 0;
  private sequence = 0;
  override transaction<T>(fn: () => T): T {
    if (this.depth === 0) return super.transaction(() => {
      this.depth++; try { return fn(); } finally { this.depth--; }
    });
    const savepoint = `work_${++this.sequence}`;
    this.db.exec(`SAVEPOINT ${savepoint}`); this.depth++;
    try { const result = fn(); this.db.exec(`RELEASE ${savepoint}`); return result; }
    catch (error) { this.db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`); throw error; }
    finally { this.depth--; }
  }
}

interface Reservation { id: string; parentRunId: string; delegationId: string; amount: number; revision: number }

export class WorkRepository {
  constructor(private store: WorkStore) {}
  createRun(input: Pick<WorkRun, 'runId' | 'ownerId' | 'projectId' | 'originBotId' | 'objective'>): WorkRun {
    for (const field of ['runId', 'ownerId', 'projectId', 'originBotId', 'objective'] as const) text(input[field], field, field === 'objective' ? 8000 : 160);
    return this.store.transaction(() => {
      const existing = this.store.get<WorkRun>('work-run', input.runId);
      if (existing) {
        if (Object.entries(input).some(([key, value]) => existing[key as keyof WorkRun] !== value)) throw new AppError('Run 标识与内容冲突', 409);
        return existing;
      }
      const run: WorkRun = { ...input, revision: 1, status: 'queued', artifactRefs: [] };
      this.store.put('work-run', run.runId, run); return run;
    });
  }
  run(id: string): WorkRun {
    const run = this.store.get<WorkRun>('work-run', id);
    if (!run) throw new AppError('工作任务不存在', 404); return run;
  }
  revise(id: string, expectedRevision: number, objective: string): WorkRun {
    objective = text(objective, '目标', 8000);
    return this.store.transaction(() => {
      const current = this.run(id);
      if (current.revision !== expectedRevision) throw new AppError('工作任务版本冲突', 409);
      const next: WorkRun = { ...current, revision: current.revision + 1, objective, status: 'queued', artifactRefs: [] };
      this.store.put('work-run', id, next); return next;
    });
  }
}
export class SharedWorkBudget implements BudgetPort {
  constructor(private store: WorkStore, private currentRun: (id: string) => WorkRun, private limit = 12) {}
  reserve(request: DelegationRequest): void {
    this.store.transaction(() => {
      const run = this.currentRun(request.parentRunId);
      if (run.ownerId !== request.ownerId || run.projectId !== request.projectId || run.revision !== request.taskRevision) throw new AppError('预算任务范围或版本不符', 409);
      if (run.status === 'cancelled') throw new AppError('工作任务已取消', 409);
      if (!Number.isSafeInteger(request.maxRequests) || request.maxRequests < 1 || request.maxRequests > this.limit) throw new AppError('预算额度无效');
      const value: Reservation = { id: request.budgetReservationId, parentRunId: request.parentRunId, delegationId: request.delegationId, amount: request.maxRequests, revision: request.taskRevision };
      const existing = this.store.get<Reservation>('work-budget', value.id);
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(value)) throw new AppError('预算身份冲突', 409);
        return;
      }
      if (this.reserved(run.runId) + value.amount > this.limit) throw new AppError('父任务共享预算已用完', 409);
      this.store.put('work-budget', value.id, value);
    });
  }
  reserved(parentRunId: string): number { return this.store.list<Reservation>('work-budget').filter(r => r.parentRunId === parentRunId).reduce((n, r) => n + r.amount, 0); }
}
export class WorkArtifactRepository implements ArtifactRepository {
  constructor(private store: WorkStore, private runs: WorkRepository, private completionStatus: (record: ArtifactRecord) => 'succeeded' | 'partial' = () => 'succeeded') {}
  get(id: string): ArtifactRecord | undefined { return this.store.get<ArtifactRecord>('work-artifact', id); }
  list(): ArtifactRecord[] { return this.store.list<ArtifactRecord>('work-artifact'); }
  commit(record: ArtifactRecord): void {
    this.store.transaction(() => {
      const run = this.runs.run(record.runId);
      if (run.revision !== record.revision) throw new AppError('成果版本已过期', 409);
      if (run.ownerId !== record.ownerId || run.projectId !== record.projectId) throw new AppError('成果范围不符', 403);
      if (run.status === 'cancelled') throw new AppError('已取消任务不能发布成果', 409);
      const existing = this.get(record.artifactId);
      if (existing && JSON.stringify(existing) !== JSON.stringify(record)) throw new AppError('成果身份冲突', 409);
      this.store.put('work-artifact', record.artifactId, record);
      this.store.put('work-run', run.runId, { ...run, status: this.completionStatus(record), artifactRefs: [...new Set([...run.artifactRefs, record.artifactId])] });
    });
  }
}
