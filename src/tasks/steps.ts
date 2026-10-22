import type { ProductStore } from '../storage/product-store.js';
import type { TaskStep } from '../contracts/events.js';

export function listTaskSteps(store: ProductStore, taskId: string): TaskStep[] {
  const steps = store.listByIdPrefix<TaskStep>('task-step', `${taskId}:`);
  return steps.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
