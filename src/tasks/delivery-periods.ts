import {
  deliverableId, type Deliverable, type DeliveryComparison, type DeliveryEdition, type DeliveryPeriod,
} from '../contracts/deliverable.js';
import type { TaskRecord } from '../contracts/domain.js';
import { watchedIssueNumber } from '../routines/issue-watch.js';
import type { ProductStore } from '../storage/product-store.js';

type Entry = { deliverable: DeliveryEdition; comparison?: DeliveryComparison };

/** A period and its edits share the same frozen source. Titles, field order and today's plan are irrelevant. */
function scopedKey(id: string, { appSource }: TaskRecord, issue?: string): string {
  return appSource ? JSON.stringify([id, appSource.connectorId, appSource.resource, appSource.revision, issue]) : id;
}

/** The absence of a goal is a separate scope. Re-linking a plan does not reassign past deliveries. */
export function inDeliveryScope(task: TaskRecord, botId: string, ownerId: string, goalId?: string): boolean {
  return task.goalAssignment?.goalId === goalId && !task.messageRecalledAt && task.origin !== 'reply'
    && !task.groupId && !task.parentTaskId && task.botId === botId && task.botSnapshot.ownerId === ownerId
    && !task.replyRetryOf && !task.simulationRetryOf;
}

function record(store: ProductStore, task: TaskRecord): Deliverable | undefined {
  const id = deliverableId(task.taskId);
  const item = store.get<Deliverable>('deliverable', id);
  if (!item || item.id !== id || item.botId !== task.botId || item.taskId !== task.taskId || item.groupId) {
    return undefined;
  }
  if (item.version === 1) return item.rootId === id && !item.previousId ? item : undefined;
  const reference = task.pageReference?.action === 'revise' ? task.pageReference : undefined;
  if (reference && (reference.rootId !== item.rootId || reference.version + 1 !== item.version)) return undefined;
  return item.previousId && item.previousId === (reference?.id ?? task.revisionOf) ? item : undefined;
}

function visibleDelivery(store: ProductStore, task: TaskRecord): DeliveryEdition | undefined {
  const item = record(store, task);
  if (!item || item.excluded) return undefined;
  // A Page survives failure of its final chat receipt. A regular result requires an actual saved, completed reply.
  if (!item.page && (item.excluded !== false || task.status !== 'succeeded' || !task.response?.trim())) return undefined;
  return { id: item.id, rootId: item.rootId, title: item.title, version: item.version };
}

// Match PageService.versions for parallel edits. Only tied versions need their publication timestamps.
function compareEditions(store: ProductStore, a: DeliveryEdition, b: DeliveryEdition): number {
  if (a.version !== b.version) return a.version - b.version;
  const published = (edition: DeliveryEdition) => store.get<Deliverable>('deliverable', edition.id)?.createdAt ?? '';
  return published(a).localeCompare(published(b)) || a.id.localeCompare(b.id);
}

/** A selected result can predate the goal timeline or belong to a plan that never had a goal. */
export function deliveryPeriod(store: ProductStore, task: TaskRecord): DeliveryPeriod | undefined {
  if (!task.routineExecution && !task.revisionOf && task.pageReference?.action !== 'revise') return undefined;
  const matches = (candidate: TaskRecord) => inDeliveryScope(candidate, task.botId, task.botSnapshot.ownerId, task.goalAssignment?.goalId);
  if (!matches(task)) return undefined;
  const selected = visibleDelivery(store, task);
  if (!selected) return undefined;
  const root = store.get<Deliverable>('deliverable', selected.rootId);
  const original = root && store.get<TaskRecord>('task', root.taskId);
  if (!original?.routineExecution || !matches(original) || record(store, original)?.id !== selected.rootId || root?.version !== 1) {
    return undefined;
  }
  const { routineId, routineName } = original.routineExecution;
  const tasks = store.deliveryTasks(task.botId, routineId).filter(matches).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return deliveryEntries(store, tasks, [task]).get(task.taskId)?.comparison ?? { routineId, routineName, startedAt: original.createdAt };
}

/** The caller supplies one scope's exact assignments, newest admissions first. No document body enters progress. */
export function deliveryEntries(store: ProductStore, tasks: readonly TaskRecord[], shown: readonly TaskRecord[]): Map<string, Entry> {
  const results = new Map<string, Entry>();
  const periods = new Map<string, Entry[]>();
  for (const task of shown) {
    const deliverable = visibleDelivery(store, task);
    if (!deliverable) continue;
    const entry = { deliverable };
    results.set(task.taskId, entry);
    const key = scopedKey(deliverable.rootId, task);
    const editions = periods.get(key) ?? [];
    editions.push(entry);
    periods.set(key, editions);
  }

  // A revision may arrive after several later periods. Find its original run before deciding which period precedes it.
  const revisions = new Map<string, DeliveryEdition & { taskId: string }>();
  const waiting = new Map<string, { entries: Entry[]; name: string; startedAt: string }>();
  for (const task of tasks) {
    if (!periods.size && !waiting.size) break;
    const routine = task.routineExecution;
    if (!routine) {
      if (!task.revisionOf && task.pageReference?.action !== 'revise') continue;
      const edit = results.get(task.taskId)?.deliverable ?? visibleDelivery(store, task);
      if (!edit || edit.version <= 1) continue;
      const key = scopedKey(edit.rootId, task);
      const prior = revisions.get(key);
      if (!prior || compareEditions(store, edit, prior) > 0) {
        revisions.set(key, { ...edit, taskId: task.taskId });
      }
      continue;
    }

    const root = deliverableId(task.taskId);
    const editionKey = scopedKey(root, task);
    // Only compare matching watches. Edits above still attach to their unique original result.
    const planKey = scopedKey(routine.routineId, task, watchedIssueNumber(task));
    const here = periods.get(editionKey);
    const later = waiting.get(planKey);
    if (!here && !later) continue;
    periods.delete(editionKey);
    // A hidden first edition can establish the period of an independently saved edit, never supply the text.
    const edited = revisions.get(editionKey);
    const original = results.get(task.taskId)?.deliverable ?? visibleDelivery(store, task);
    const anchor = original ?? (edited && record(store, task));
    if (!anchor || anchor.rootId !== root || anchor.version !== 1) continue;
    if (later) {
      const previous = edited ?? (original && { ...original, taskId: task.taskId });
      if (!previous) continue;
      for (const entry of later.entries) {
        entry.comparison = {
          routineId: routine.routineId, routineName: later.name, startedAt: later.startedAt,
          previous: { ...previous, startedAt: task.createdAt },
        };
      }
      waiting.delete(planKey);
    }
    if (here) waiting.set(planKey, { entries: here, name: routine.routineName, startedAt: task.createdAt });
  }
  return results;
}
