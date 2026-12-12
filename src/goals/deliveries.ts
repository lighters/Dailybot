import { deliverableId, type Deliverable } from '../contracts/deliverable.js';
import type { TaskRecord } from '../contracts/domain.js';
import { GOAL_PROGRESS_RUNS, type GoalComparison, type GoalDelivery } from '../contracts/goals.js';
import type { ProductStore } from '../storage/product-store.js';

type Entry = { deliverable: GoalDelivery; comparison?: GoalComparison };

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

function visibleDelivery(store: ProductStore, task: TaskRecord): GoalDelivery | undefined {
  const item = record(store, task);
  if (!item || item.excluded) return undefined;
  // A Page survives failure of its final chat receipt. A regular result requires an actual saved, completed reply.
  if (!item.page && (item.excluded !== false || task.status !== 'succeeded' || !task.response?.trim())) return undefined;
  return { id: item.id, rootId: item.rootId, title: item.title, version: item.version };
}

/** The caller supplies one goal's exact assignments, newest admissions first. No document body enters progress. */
export function goalDeliveries(store: ProductStore, tasks: readonly TaskRecord[]): Map<string, Entry> {
  const results = new Map<string, Entry>();
  const periods = new Map<string, Entry[]>();
  for (const task of tasks.slice(0, GOAL_PROGRESS_RUNS)) {
    const deliverable = visibleDelivery(store, task);
    if (!deliverable) continue;
    const entry = { deliverable };
    results.set(task.taskId, entry);
    const editions = periods.get(deliverable.rootId) ?? [];
    editions.push(entry);
    periods.set(deliverable.rootId, editions);
  }

  // A revision may arrive after several later periods. Find its original run before deciding which period precedes it.
  const revisions = new Map<string, GoalDelivery & { taskId: string }>();
  const waiting = new Map<string, { entries: Entry[]; name: string; startedAt: string }>();
  for (const task of tasks) {
    if (!periods.size && !waiting.size) break;
    const routine = task.routineExecution;
    if (!routine) {
      if (!task.revisionOf && task.pageReference?.action !== 'revise') continue;
      const edit = results.get(task.taskId)?.deliverable ?? visibleDelivery(store, task);
      if (edit && edit.version > 1 && (revisions.get(edit.rootId)?.version ?? 0) < edit.version) {
        revisions.set(edit.rootId, { ...edit, taskId: task.taskId });
      }
      continue;
    }

    const root = deliverableId(task.taskId);
    const here = periods.get(root);
    const later = waiting.get(routine.routineId);
    if (!here && !later) continue;
    periods.delete(root);
    // A hidden first edition can establish the period of an independently saved edit, never supply the text.
    const edited = revisions.get(root);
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
      waiting.delete(routine.routineId);
    }
    if (here) waiting.set(routine.routineId, { entries: here, name: routine.routineName, startedAt: task.createdAt });
  }
  return results;
}
