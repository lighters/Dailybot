import { AppError, type TaskRecord } from '../contracts/domain.js';
import { deliverableId, deliverableTitle, isDeliverable, type Deliverable } from '../contracts/deliverable.js';
import type { ProductStore } from '../storage/product-store.js';

const DELIVERABLE_MISSING = '成果不存在或不属于这个助手';
const LIST_LIMIT = 50;

/** Results projected from finished tasks; the task stays the source of the text, this index adds versions and lookup. */
export class DeliverableService {
  constructor(private store: ProductStore) {}

  forTask(taskId: string): Deliverable | undefined {
    return this.store.get<Deliverable>('deliverable', deliverableId(taskId));
  }

  get(id: string): Deliverable | undefined {
    return this.store.get<Deliverable>('deliverable', id);
  }

  /** The result a message continues from; it must belong to the same Bot. */
  resolve(botId: string, id: string): Deliverable {
    const deliverable = this.get(id);
    if (!deliverable || deliverable.botId !== botId) throw new AppError(DELIVERABLE_MISSING, 404);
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

  /** Newest first; the query matches the title or the name of the Bot it belongs to (`botNames`). */
  list(query = '', botNames: ReadonlyMap<string, string> = new Map()): Deliverable[] {
    const needle = query.trim().toLocaleLowerCase();
    const matches = (d: Deliverable) =>
      d.title.toLocaleLowerCase().includes(needle) || (botNames.get(d.botId) ?? '').toLocaleLowerCase().includes(needle);
    return this.store.list<Deliverable>('deliverable')
      .filter(d => !needle || matches(d))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, LIST_LIMIT);
  }

  /** Called when a task finished with a reply; plan confirmations and summaries are not results. */
  record(task: TaskRecord, response: string): Deliverable | undefined {
    if (task.routineResult || task.origin === 'summary' || task.origin === 'delegation' || !isDeliverable(response)) return undefined;
    const id = deliverableId(task.taskId);
    const existing = this.get(id);
    if (existing) return existing;
    const previous = task.revisionOf ? this.get(task.revisionOf) : undefined;
    const deliverable: Deliverable = {
      id, botId: task.botId, taskId: task.taskId, title: deliverableTitle(response),
      version: previous ? previous.version + 1 : 1, rootId: previous ? previous.rootId : id,
      ...(previous ? { previousId: previous.id } : {}), createdAt: task.updatedAt,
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
