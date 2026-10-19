import type { ProductStore } from '../../storage/product-store.js';
import { shanghaiDayWindow } from '../budget-settings.js';
import type { FallbackReason } from './failures.js';
import type { HealthSnapshot } from './policy.js';

const MODEL_HEALTH_KIND = 'model-health';
const PROVIDER_HEALTH_KIND = 'provider-health';
const MODEL_SERVED_KIND = 'model-served';
const NEEDS_REAUTH = 'needs_reauth';
const DEFAULT_FREE_QUOTA_ERROR = 'user_quota_exhausted';

interface ModelHealthRecord {
  providerId: string;
  modelId: string;
  lastFailureAt: string;
  reason: FallbackReason;
  consecutiveFailures: number;
  /** The free-model gateway's error type, kept so a skipped request can still say why. */
  freeError?: string;
}

interface ModelServedRecord {
  providerId: string;
  modelId: string;
  lastSuccessAt: string;
}

interface ProviderHealthRecord {
  status: typeof NEEDS_REAUTH;
  since: string;
}

export class ModelHealth {
  constructor(private readonly store: ProductStore) {}

  recordFailure(providerId: string, modelId: string, reason: FallbackReason, now: Date, freeError?: string): void {
    this.store.transaction(() => {
      const id = `${providerId}/${modelId}`;
      const previous = this.store.get<ModelHealthRecord>(MODEL_HEALTH_KIND, id);
      const record: ModelHealthRecord = {
        providerId,
        modelId,
        lastFailureAt: now.toISOString(),
        reason,
        consecutiveFailures: (previous?.consecutiveFailures ?? 0) + 1,
        ...(freeError ? { freeError } : {}),
      };
      this.store.put(MODEL_HEALTH_KIND, id, record);
      if (reason === 'auth') this.markNeedsReauth(providerId, now);
    });
  }

  recordSuccess(providerId: string, modelId: string, now: Date): void {
    const id = `${providerId}/${modelId}`;
    this.store.transaction(() => {
      this.store.remove(MODEL_HEALTH_KIND, id);
      const record: ModelServedRecord = { providerId, modelId, lastSuccessAt: now.toISOString() };
      this.store.put(MODEL_SERVED_KIND, id, record);
    });
  }

  markNeedsReauth(providerId: string, now: Date): void {
    const record: ProviderHealthRecord = { status: NEEDS_REAUTH, since: now.toISOString() };
    this.store.put(PROVIDER_HEALTH_KIND, providerId, record);
  }

  clearProvider(providerId: string): void {
    this.store.transaction(() => {
      this.store.remove(PROVIDER_HEALTH_KIND, providerId);
      for (const record of this.store.list<ModelHealthRecord>(MODEL_HEALTH_KIND)) {
        if (record.providerId === providerId) this.store.remove(MODEL_HEALTH_KIND, `${record.providerId}/${record.modelId}`);
      }
      // A new credential may serve a different set of models.
      for (const record of this.store.list<ModelServedRecord>(MODEL_SERVED_KIND)) {
        if (record.providerId === providerId) this.store.remove(MODEL_SERVED_KIND, `${record.providerId}/${record.modelId}`);
      }
    });
  }

  /** The gateway error behind a free-quota failure recorded in the current Shanghai day, if any. */
  freeQuotaErrorToday(providerId: string, modelId: string, now: Date): string | undefined {
    const record = this.store.get<ModelHealthRecord>(MODEL_HEALTH_KIND, `${providerId}/${modelId}`);
    if (record?.reason !== 'free_quota') return undefined;
    const day = shanghaiDayWindow(now.getTime());
    if (record.lastFailureAt < day.start || record.lastFailureAt >= day.end) return undefined;
    return record.freeError ?? DEFAULT_FREE_QUOTA_ERROR;
  }

  needsReauth(providerId: string): boolean {
    return this.store.get<ProviderHealthRecord>(PROVIDER_HEALTH_KIND, providerId)?.status === NEEDS_REAUTH;
  }

  snapshot(): HealthSnapshot {
    const failures: HealthSnapshot['failures'] = {};
    for (const record of this.store.list<ModelHealthRecord>(MODEL_HEALTH_KIND)) {
      failures[`${record.providerId}/${record.modelId}`] = { lastFailureAt: record.lastFailureAt, reason: record.reason };
    }
    const served: NonNullable<HealthSnapshot['served']> = {};
    for (const record of this.store.list<ModelServedRecord>(MODEL_SERVED_KIND)) {
      served[`${record.providerId}/${record.modelId}`] = { lastSuccessAt: record.lastSuccessAt };
    }
    const needsReauth = new Set<string>();
    const rows = this.store.db.prepare('SELECT id FROM records WHERE kind=?').all(PROVIDER_HEALTH_KIND) as { id: string }[];
    for (const row of rows) needsReauth.add(row.id);
    return { failures, needsReauth, served };
  }
}
