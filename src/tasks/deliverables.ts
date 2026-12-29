import { forgetAdoption } from './result-practice.js';
import { AppError, type TaskRecord } from '../contracts/domain.js';
import { GROUP_STATUS_PREFIX, NO_CLOSING_MARK } from '../contracts/group-chat.js';
import {
  DELIVERABLE_LIST_LIMIT, GROUP_RESULT_NOT_REVISABLE, deliverableId, deliverableTitle, isDeliverable,
  type Deliverable, type DeliverableSelection,
} from '../contracts/deliverable.js';
import type { ProductStore } from '../storage/product-store.js';
import { unchangedRun } from '../notifications/service.js';
import { deliveryPeriod } from './delivery-periods.js';

const DELIVERABLE_MISSING = '成果不存在或不属于这个助手';
const SHANGHAI_OFFSET = '+08:00';
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface DeliverableFilters { botId?: string; from?: string; to?: string; selection?: DeliverableSelection }

function dayBoundary(day: string | undefined): number | undefined {
  if (day === undefined) return undefined;
  const timestamp = Date.parse(`${day}T00:00:00${SHANGHAI_OFFSET}`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || !Number.isFinite(timestamp) ||
    new Date(timestamp + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10) !== day) {
    throw new AppError('日期需为有效的 YYYY-MM-DD', 400);
  }
  return timestamp;
}

/** Results projected from finished tasks; the task stays the source of the text, this index adds versions and lookup. */
export class DeliverableService {
  constructor(private store: ProductStore) {}

  forTask(taskId: string): Deliverable | undefined {
    return this.store.get<Deliverable>('deliverable', deliverableId(taskId));
  }

  forTasks(taskIds: readonly string[]): Deliverable[] {
    return this.store.listByIds<Deliverable>('deliverable', taskIds.map(deliverableId));
  }

  get(id: string): Deliverable | undefined {
    return this.store.get<Deliverable>('deliverable', id);
  }

  period(task: TaskRecord) {
    return deliveryPeriod(this.store, task);
  }

  /** The result a message continues from; it must belong to the same Bot. */
  resolve(botId: string, id: string): Deliverable {
    const deliverable = this.get(id);
    if (!deliverable || deliverable.botId !== botId) throw new AppError(DELIVERABLE_MISSING, 404);
    if (deliverable.groupId) throw new AppError(GROUP_RESULT_NOT_REVISABLE, 409);
    return deliverable;
  }

  versions(id: string): Deliverable[] {
    const deliverable = this.get(id);
    if (!deliverable) return [];
    // Two replies can continue the same version (a branch); creation time keeps their order stable.
    // A version chain never leaves its Bot, so only that Bot's results are read.
    return this.store.listWhere<Deliverable>('deliverable', { botId: deliverable.botId })
      .filter(d => d.rootId === deliverable.rootId)
      .sort((a, b) => a.version - b.version || a.createdAt.localeCompare(b.createdAt));
  }

  /** Every result of one Bot, so each chat message can show its version however many results exist. */
  forBot(botId: string): Deliverable[] {
    return this.store.listWhere<Deliverable>('deliverable', { botId });
  }

  /** Newest first; the query matches the title, the name of the Bot it belongs to, or the group it was said in. */
  list(
    query = '', botNames: ReadonlyMap<string, string> = new Map(), filters: DeliverableFilters = {},
    visible: (deliverable: Deliverable) => boolean = () => true,
    groupNames: ReadonlyMap<string, string> = new Map(),
  ): Deliverable[] {
    const from = dayBoundary(filters.from);
    const to = dayBoundary(filters.to);
    if (from !== undefined && to !== undefined && from > to) throw new AppError('开始日期不能晚于结束日期', 400);
    const needle = query.trim().toLocaleLowerCase();
    const named = (name: string | undefined) => (name ?? '').toLocaleLowerCase().includes(needle);
    const matches = (d: Deliverable) => d.title.toLocaleLowerCase().includes(needle) || named(botNames.get(d.botId))
      || (d.groupId !== undefined && named(groupNames.get(d.groupId)));
    const candidates = filters.botId
      ? this.store.listWhere<Deliverable>('deliverable', { botId: filters.botId })
      : this.store.list<Deliverable>('deliverable');
    const shown: Deliverable[] = [];
    // `visible` reads the result's task, so it runs last and only until the page is full.
    const newestFirst = candidates
      .filter(d => !d.excluded)
      .filter(d => filters.selection === undefined ||
        (filters.selection === 'saved' ? d.excluded === false : d.excluded === undefined))
      .filter(d => from === undefined || Date.parse(d.createdAt) >= from)
      .filter(d => to === undefined || Date.parse(d.createdAt) < to + DAY_MS)
      .filter(d => !needle || matches(d))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const deliverable of newestFirst) {
      if (shown.length === DELIVERABLE_LIST_LIMIT) break;
      if (visible(deliverable)) shown.push(deliverable);
    }
    return shown;
  }

  /** Selection never deletes the record: existing revisions and provenance keep resolving to the same id. */
  setSaved(task: TaskRecord, saved: boolean): Deliverable {
    const response = task.response;
    const published = this.forTask(task.taskId);
    if (published?.page && !task.messageRecalledAt) {
      return this.store.transaction(() => {
        const result = { ...published, excluded: !saved };
        this.store.put('deliverable', result.id, result);
        if (!saved) forgetAdoption(this.store, result);
        this.store.appendEvent({ type: 'task.updated', botId: task.botId, taskId: task.taskId,
          data: { deliverableId: result.id, saved } });
        return result;
      });
    }
    // A member's reply in a group is its own message there; a chat's hand-off child only feeds the host's reply.
    // A turn that asked a question card did no work yet: its reply points at the card. Removing stays allowed, so one
    // saved before this rule can still leave 成果.
    const handOff = task.origin === 'delegation' && !task.groupId;
    if (task.status !== 'succeeded' || !response?.trim() || response.trim() === NO_CLOSING_MARK ||
      (task.origin === 'group' && response.startsWith(GROUP_STATUS_PREFIX)) || task.messageRecalledAt ||
      task.routineResult || task.origin === 'summary' || handOff || (saved && task.questionId)) {
      throw new AppError('仅能保存已完成的普通回复为成果', 409);
    }
    return this.store.transaction(() => {
      const existing = this.forTask(task.taskId) ?? this.create(task, response);
      const deliverable: Deliverable = { ...existing, excluded: !saved };
      delete deliverable.savedByRoutine;
      this.store.put('deliverable', deliverable.id, deliverable);
      if (!saved) forgetAdoption(this.store, deliverable);
      this.store.appendEvent({
        type: 'task.updated', botId: task.botId, taskId: task.taskId,
        data: { deliverableId: deliverable.id, saved },
      });
      return deliverable;
    });
  }

  /** Called when a task finished with a reply; plan confirmations and summaries are not results. */
  record(task: TaskRecord, response: string): Deliverable | undefined {
    if (task.messageRecalledAt || task.routineResult || task.origin === 'summary' || task.origin === 'delegation' ||
      task.origin === 'group' || task.questionId) return undefined;
    const save = task.origin === 'routine' && task.routineExecution?.saveResults === true && task.status === 'succeeded'
      && !task.responseTruncated && !task.proposalIds?.length && !task.createdBotId && !task.parentTaskId && !task.groupId
      && Boolean(response.trim()) && response.trim() !== NO_CLOSING_MARK && !unchangedRun(task, response);
    if (!save && !isDeliverable(response)) return undefined;
    const id = deliverableId(task.taskId);
    const existing = this.get(id);
    if (existing) return existing;
    return this.create(task, response, save);
  }

  private create(task: TaskRecord, response: string, savedByRoutine = false): Deliverable {
    const id = deliverableId(task.taskId);
    const previous = task.revisionOf ? this.get(task.revisionOf) : undefined;
    const deliverable: Deliverable = {
      id, botId: task.botId, taskId: task.taskId, title: deliverableTitle(response),
      version: previous ? previous.version + 1 : 1, rootId: previous ? previous.rootId : id,
      ...(previous ? { previousId: previous.id } : {}), createdAt: task.updatedAt,
      ...(task.groupId ? { groupId: task.groupId } : {}),
      ...(task.responseTruncated ? { truncated: true } : {}),
      ...(savedByRoutine ? { excluded: false, savedByRoutine: true } : {}),
    };
    this.store.put('deliverable', id, deliverable);
    return deliverable;
  }

  /** Results from before this index existed are added once at host start; ids are derived, so this is idempotent. */
  backfill(tasks: readonly TaskRecord[]) {
    for (const task of [...tasks].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      if (task.status === 'succeeded' && task.response) this.record(task, task.response);
    }
  }
}
