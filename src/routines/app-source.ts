import type { BotRoutine } from '../bots/workspace.js';
import { type AppSource, isAppSource, sameAppSource } from '../contracts/app-source.js';
import { AppError, type TaskRecord } from '../contracts/domain.js';
import type { ProductStore } from '../storage/product-store.js';

export const APP_SOURCE_OR_MAIL = '已限定应用资料的计划不能同时按新邮件触发。请在计划表单中选择一种方式。';

/** A plan or revision based on a result keeps its scope. Only the plan form may explicitly clear a free choice. */
export function inheritAppSource(requested?: AppSource | null, inherited?: AppSource): AppSource | undefined {
  if (inherited !== undefined && requested !== undefined && !sameAppSource(inherited, requested)) {
    throw new AppError('来源成果已限定应用资料。请沿用原资料，或先解除与来源成果的关联。', 409);
  }
  const source = inherited ?? requested;
  if (source === undefined || source === null) return;
  if (!isAppSource(source)) throw new AppError('请重新选择应用资料');
  return { connectorId: source.connectorId, resource: source.resource, revision: source.revision };
}

/** A plan saved before scopes were stored on plans may still repeat a scoped result. */
export function routineAppSource(store: ProductStore, plan: Pick<BotRoutine, 'appSource' | 'source'>) {
  return plan.appSource ?? (plan.source && store.get<TaskRecord>('task', plan.source.taskId)?.appSource);
}
