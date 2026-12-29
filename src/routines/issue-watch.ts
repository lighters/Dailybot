import { randomUUID } from 'node:crypto';
import type { BotRoutine } from '../bots/workspace.js';
import { asRecord, ConnectorError } from '../connectors/framework/contract.js';
import type { ConnectorService } from '../connectors/framework/service.js';
import { type AppSource, sameAppSource } from '../contracts/app-source.js';
import { AppError, type BotDefinition, type TaskRecord } from '../contracts/domain.js';
import { NO_CLOSING_MARK } from '../contracts/group-chat.js';
import {
  GITEE_ISSUE_NUMBER, GITEE_ISSUE_STATES, type IssueBlock, type IssueProbe, type IssueWatch, type IssueWatchStatus,
} from '../contracts/issue-watch.js';
import type { ProductStore } from '../storage/product-store.js';
import type { TaskService } from '../tasks/service.js';
import type { RoutineSchedule } from './schedule.js';

const CHECK = 'gitee-issue-check';
export const ISSUE_BLOCK = 'gitee-issue-block';
const PROBE = 'gitee-issue-probe';
const PROBE_LIFETIME = 5 * 60_000;
const RETRY_PROBE = '上次试读已失效，请重新试读。';
const MAX_CONCURRENT = 2;
const CHANGED = '计划已变更，请重新核对 Gitee Issue';
const INVALID = '无法确认 Gitee Issue 的身份或状态。请核对仓库、编号和访问权限。';

export function watchedIssueNumber(task: TaskRecord) {
  return task.routineExecution?.issueChange?.number ?? task.manualIssueNumber;
}

export function validatedIssueWatch(value: unknown, source: AppSource | undefined, schedule: RoutineSchedule): IssueWatch {
  if (source?.connectorId !== 'gitee' || schedule.kind === 'once') {
    throw new AppError('跟进 Issue 状态需要选择一个 Gitee 仓库，并设置重复执行时间。', 409);
  }
  const number = value && typeof value === 'object' && 'number' in value ? value.number : undefined;
  if (typeof number !== 'string' || !GITEE_ISSUE_NUMBER.test(number)) {
    throw new AppError('请输入 Gitee Issue 编号，例如 I8ABC。');
  }
  return { number };
}

/** Private per-plan state. A preview can observe a newer state while an earlier change is still being handled. */
export interface IssueCheck extends IssueWatchStatus {
  issueId: number;
  principalKey?: string;
  pendingTaskId?: string;
}

type SavedProbe = IssueProbe & {
  revision: number; blockId: string; appSource: AppSource; issueId: number; lastTaskId?: string;
};
export type IssueRecovery = { expectedRevision: number; blockId: string; appSource?: AppSource; probeId?: string };

/** Written in the pause transaction. A new episode gets its own id even if the same Issue fails again. */
export function blockIssue(store: ProductStore, routineId: string) {
  const block: IssueBlock = { id: randomUUID(), routineId, createdAt: new Date().toISOString() };
  store.put(ISSUE_BLOCK, routineId, block);
}

export class IssueAccessError extends AppError {}

export function withIssueStatus(store: ProductStore, routine: BotRoutine): BotRoutine {
  if (!routine.issueWatch) return routine;
  const issueBlock = routine.paused && store.get<IssueBlock>(ISSUE_BLOCK, routine.id);
  const view = issueBlock ? { ...routine, issueBlock } : routine;
  const check = store.get<IssueCheck>(CHECK, routine.id);
  if (!check) return view;
  const { state, baseline, checkedAt } = check;
  return { ...view, issueWatchStatus: { state, baseline, checkedAt } };
}

export function forgetIssueCheck(store: ProductStore, id: string) {
  store.remove(CHECK, id);
  store.remove(ISSUE_BLOCK, id);
  store.remove(PROBE, id);
}

export function recordIssueCheck(store: ProductStore, id: string, check: IssueCheck, taskId?: string) {
  store.put(CHECK, id, taskId ? { ...check, pendingTaskId: taskId } : check);
}

/** An unfinished answer cannot settle the change or serve as the comparison on a retry. */
export function completeIssueReply(task: TaskRecord): boolean {
  const response = task.response?.trim();
  return task.status === 'succeeded' && !!response && response !== NO_CLOSING_MARK && !task.responseTruncated
    && !task.questionId && !task.proposalIds?.length;
}

/** Inside the reply transaction. Manual runs never consume a change. A replaced watch drops the old pending id. */
export function settleIssueCheck(store: ProductStore, task: TaskRecord) {
  const run = task.routineExecution;
  if (!run?.issueChange || run.manual) return;
  const check = store.get<IssueCheck>(CHECK, run.routineId);
  if (check?.pendingTaskId !== task.taskId) return;
  recordIssueCheck(store, run.routineId, {
    ...check, pendingTaskId: undefined, baseline: completeIssueReply(task) ? run.issueChange.to : check.baseline,
  });
}

/** One read per due time, using exactly the grant that a new plan run would freeze. */
export class IssueWatchService {
  private pending = new Map<string, Promise<unknown>>();
  private closed = false;

  constructor(private store: ProductStore, private tasks: TaskService, private connectors: ConnectorService) {}

  available(id: string) {
    return !this.closed && this.pending.size < MAX_CONCURRENT && !this.pending.has(id);
  }

  current(routine: BotRoutine) {
    if (this.closed) return;
    const latest = this.store.get<BotRoutine>('bot-routine', routine.id);
    if (!latest || latest.deleted || latest.paused !== routine.paused
      || latest.revision !== routine.revision || latest.botId !== routine.botId
      || latest.nextRunAt !== routine.nextRunAt || latest.lastTaskId !== routine.lastTaskId
      || latest.issueWatch?.number !== routine.issueWatch?.number || !sameAppSource(latest.appSource, routine.appSource)
      || this.store.get<BotDefinition>('bot', latest.botId)?.status !== 'active') return;
    return latest;
  }

  check(routine: BotRoutine, accept: (latest: BotRoutine, check: IssueCheck) => void) {
    if (routine.paused) throw new AppError(CHANGED, 409);
    if (!this.available(routine.id)) throw new AppError('正在核对 Gitee Issue，请稍后再试。', 409);
    const job = this.read(routine).then(observation => {
      const latest = this.current(routine);
      if (!latest) throw new AppError(CHANGED, 409);
      this.tasks.freezeConnectorContext(latest.botId, latest.appSource);
      const saved = this.store.get<IssueCheck>(CHECK, routine.id);
      if (saved && saved.issueId !== observation.issueId) throw new IssueAccessError(INVALID, 409);
      accept(latest, { ...saved, baseline: saved?.baseline ?? observation.state, ...observation, checkedAt: new Date().toISOString() });
    }).finally(() => this.pending.delete(routine.id));
    this.pending.set(routine.id, job);
    return job;
  }

  /** A successful probe never repairs a grant or changes the last observation. Confirm against a fresh read. */
  recover(
    routine: BotRoutine, input: IssueRecovery,
    resume: (latest: BotRoutine, source: AppSource, check: IssueCheck) => BotRoutine,
  ) {
    const { id, appSource: original, revision, lastTaskId } = routine;
    const { blockId, probeId } = input;
    const block = () => this.store.get<IssueBlock>(ISSUE_BLOCK, id);
    if (!original || !routine.paused || revision !== input.expectedRevision || block()?.id !== blockId) {
      throw new AppError(CHANGED, 409);
    }
    if (!this.available(id)) throw new AppError('正在核对 Gitee Issue，请稍后再试。', 409);
    const probe = probeId ? this.store.get<SavedProbe>(PROBE, id) : undefined;
    if (probeId && (!probe || input.appSource || probe.probeId !== probeId || probe.blockId !== blockId
      || probe.revision !== revision || probe.lastTaskId !== lastTaskId || Date.now() - Date.parse(probe.checkedAt) > PROBE_LIFETIME)) {
      throw new AppError(RETRY_PROBE, 409);
    }
    const appSource = probe?.appSource ?? input.appSource ?? original;
    if (appSource.connectorId !== 'gitee' || appSource.resource !== original.resource) throw new AppError(CHANGED, 409);
    this.store.remove(PROBE, id);
    const job = this.read(routine, false, appSource).then(observation => {
      const latest = this.current(routine);
      if (!latest || block()?.id !== blockId) throw new AppError(CHANGED, 409);
      this.tasks.freezeConnectorContext(latest.botId, appSource);
      const saved = this.store.get<IssueCheck>(CHECK, id);
      const { state, issueId, principalKey } = observation;
      const checkedAt = new Date().toISOString();
      const sameAccount = sameAppSource(appSource, original) || (!!principalKey && saved?.principalKey === principalKey);
      if (saved && sameAccount && saved.issueId !== issueId) {
        throw new AppError('这个编号已指向另一条 Issue。请重新选择跟进对象，或为新 Issue 单独添加计划。', 409);
      }
      const resetBaseline = !saved || !sameAccount;
      const baseline = resetBaseline ? state : saved.baseline;
      if (probe) {
        if (probe.issueId !== issueId || probe.resetBaseline !== resetBaseline || probe.baseline !== baseline) {
          throw new AppError(RETRY_PROBE, 409);
        }
        return resume(latest, appSource, { ...observation, baseline, checkedAt });
      }
      const preview: IssueProbe = { probeId: randomUUID(), state, checkedAt, resetBaseline, baseline };
      const record: SavedProbe = { ...preview, blockId, revision, lastTaskId, issueId, appSource };
      this.store.put(PROBE, id, record);
      return preview;
    }).finally(() => this.pending.delete(id));
    this.pending.set(id, job);
    return job;
  }

  /** Read before admission. There is no row to run until both the plan and the baseline can commit. */
  initial<T>(requestId: string, draft: BotRoutine, save: (check: IssueCheck) => T) {
    const key = `new:${requestId}`;
    if (!this.available(key)) throw new AppError('正在核对 Gitee Issue，请稍后再试。', 409);
    const job = this.read(draft, true).then(observation => {
      if (this.closed) throw new AppError(CHANGED, 409);
      return save({ ...observation, baseline: observation.state, checkedAt: new Date().toISOString() });
    }, error => {
      // Unlike a lost response from the save, a failed probe is known not to have created anything.
      if (error instanceof AppError) throw new AppError(`未添加计划。首次核对失败。${error.message}`, 409);
      throw error;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    return job;
  }

  private async read(routine: BotRoutine, draft = false, appSource = routine.appSource) {
    const { botId, issueWatch } = routine;
    const current = () => !this.closed && (draft || !!this.current(routine));
    if (!current() || !appSource || !issueWatch || routine.trigger) throw new AppError(CHANGED, 409);
    const { number } = validatedIssueWatch(issueWatch, appSource, routine.schedule!);
    const repo = appSource.resource;
    const grant = this.tasks.freezeConnectorContext(botId, appSource).connectorGrants![0];
    try {
      const result = await this.connectors.read('gitee', 'gitee_get_issue', { repo, number, stateOnly: true }, repo, undefined, {
        botId, principalKey: grant.principalKey, connectionRevision: grant.connectionRevision,
      });
      const item = asRecord(result.items[0]);
      const state = GITEE_ISSUE_STATES.find(value => value === item.state);
      if (!state || item.number !== number || typeof item.id !== 'number') throw new IssueAccessError(INVALID, 409);
      return { issueId: item.id, state, principalKey: grant.principalKey };
    } catch (error) {
      if (!(error instanceof ConnectorError)) throw error;
      if (error.kind === 'needs_reauth' && current() && this.connectors.matchesBinding('gitee', grant)) {
        this.connectors.markNeedsReauth('gitee');
      }
      const transient = error.kind === 'rate_limited' || error.kind === 'unavailable';
      if (transient) throw new AppError(error.message, 503);
      if (error.kind === 'forbidden') throw new IssueAccessError('Gitee 拒绝读取，请核对原账号和仓库权限。', 409);
      if (error.kind === 'needs_reauth') throw new IssueAccessError('Gitee 授权已失效，请重新连接原账号。', 409);
      if (error.kind === 'not_found') throw new IssueAccessError('找不到原 Issue，请核对仓库、编号和访问权限。', 409);
      throw new IssueAccessError(error.message, 409);
    }
  }

  async close() {
    this.closed = true;
    await Promise.allSettled(this.pending.values());
  }
}
