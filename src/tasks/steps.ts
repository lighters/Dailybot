import type { ProductStore } from '../storage/product-store.js';
import type { TaskStep } from '../contracts/events.js';

export function listTaskSteps(store: ProductStore, taskId: string): TaskStep[] {
  const rows = store.db
    .prepare("SELECT data FROM records WHERE kind = 'task-step' AND id LIKE ?")
    .all(`${taskId}:%`) as { data: string }[];
  const steps = rows.map(r => JSON.parse(r.data) as TaskStep);
  return steps.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
