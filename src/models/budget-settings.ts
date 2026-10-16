import { AppError, type ModelSelection } from '../contracts/domain.js';
import { ProductStore } from '../storage/product-store.js';

// Migration 6 marks the pre-routing selection deprecated; it is kept only so an older binary can roll back.
export function readLegacySelection(store: ProductStore): ModelSelection | undefined {
  const selected = store.get<ModelSelection & { deprecated?: boolean }>('settings', 'model');
  return selected?.deprecated === true ? undefined : selected;
}

export interface RuntimeSettings {
  maxConcurrentRequests: number;
}
export const DEFAULT_RUNTIME: Readonly<RuntimeSettings> = {
  maxConcurrentRequests: 2,
};
export function readRuntimeSettings(store: ProductStore): RuntimeSettings {
  return store.get<RuntimeSettings>('settings', 'runtime') ?? { ...DEFAULT_RUNTIME };
}

export interface BudgetSettings {
  dailyLiveRequests: number;
  perTaskRequests: number;
}
export const DEFAULT_BUDGET: Readonly<BudgetSettings> = {
  dailyLiveRequests: 100,
  perTaskRequests: 12,
};
export function readBudgetSettings(store: ProductStore): BudgetSettings {
  return store.get<BudgetSettings>('settings', 'model-budget') ?? { ...DEFAULT_BUDGET };
}
export function updateBudgetSettings(store: ProductStore, input: unknown): BudgetSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('模型预算设置无效');
  const value = input as Record<string, unknown>;
  const allowed = ['dailyLiveRequests', 'perTaskRequests', 'maxConcurrentRequests'];
  if (
    Object.keys(value).some(key => !allowed.includes(key)) ||
    !Number.isInteger(value.dailyLiveRequests) ||
    typeof value.dailyLiveRequests !== 'number' ||
    value.dailyLiveRequests < 0 ||
    value.dailyLiveRequests > 100000 ||
    !Number.isInteger(value.perTaskRequests) ||
    typeof value.perTaskRequests !== 'number' ||
    value.perTaskRequests < 1 ||
    value.perTaskRequests > 1000
  ) {
    throw new AppError('每日真实模型请求应为 0–100000 的整数，单任务请求应为 1–1000 的整数');
  }
  if (value.maxConcurrentRequests !== undefined) {
    if (
      !Number.isInteger(value.maxConcurrentRequests) ||
      typeof value.maxConcurrentRequests !== 'number' ||
      value.maxConcurrentRequests < 1 ||
      value.maxConcurrentRequests > 8
    ) {
      throw new AppError('最大并发请求数应为 1–8 的整数');
    }
    store.put('settings', 'runtime', {
      maxConcurrentRequests: value.maxConcurrentRequests,
    });
  }
  const budget = {
    dailyLiveRequests: value.dailyLiveRequests,
    perTaskRequests: value.perTaskRequests,
  };
  store.put('settings', 'model-budget', budget);
  return budget;
}
/** China Standard Time day boundaries expressed as UTC instants, with no locale dependency. */
export function shanghaiDayWindow(now = Date.now()) {
  const start = Math.floor((now + 8 * 3600_000) / 86400_000) * 86400_000 - 8 * 3600_000;
  return { start: new Date(start).toISOString(), end: new Date(start + 86400_000).toISOString() };
}
export function todayLiveCalls(store: ProductStore, now = Date.now()): number {
  const { start, end } = shanghaiDayWindow(now);
  return Number((store.db.prepare("SELECT count(*) AS n FROM calls WHERE provider <> 'faux' AND created_at >= ? AND created_at < ?").get(start, end) as { n: number }).n);
}
