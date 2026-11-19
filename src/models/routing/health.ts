import type { ProductStore } from '../../storage/product-store.js';
import { shanghaiDayWindow } from '../budget-settings.js';
import { FREE_PROVIDER_ID } from '../free-model.js';
import type { FallbackReason } from './failures.js';
import { HEALTH_WINDOW_MS, type HealthSnapshot } from './policy.js';
import type { FreeErrorType } from '../../contracts/free-errors.js';

const MODEL_HEALTH_KIND = 'model-health';
const PROVIDER_HEALTH_KIND = 'provider-health';
const MODEL_SERVED_KIND = 'model-served';
const NEEDS_REAUTH = 'needs_reauth';
const USER_QUOTA_ERROR: FreeErrorType = 'user_quota_exhausted';

interface ModelHealthRecord {
  providerId: string;
  modelId: string;
  lastFailureAt: string;
  reason: FallbackReason;
  consecutiveFailures: number;
  /** The free-model gateway's error type, kept so a skipped request can still say why. */
  freeError?: FreeErrorType;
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
  private readonly credentialGenerations = new Map<string, number>();

  constructor(private readonly store: ProductStore) {}

  credentialGeneration(providerId: string): number {
    return this.credentialGenerations.get(providerId) ?? 0;
  }

  recordFailure(providerId: string, modelId: string, reason: FallbackReason, now: Date, freeError?: FreeErrorType): void {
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
    this.credentialGenerations.set(providerId, this.credentialGeneration(providerId) + 1);
  }

  /** The free gateway's refusal that still holds at `now`, if any. */
  activeFreeQuotaError(providerId: string, modelId: string, now: Date): FreeErrorType | undefined {
    if (providerId !== FREE_PROVIDER_ID) return undefined;
    const record = this.store.get<ModelHealthRecord>(MODEL_HEALTH_KIND, `${providerId}/${modelId}`);
    if (record?.reason !== 'free_quota') return undefined;
    const freeError = record.freeError ?? USER_QUOTA_ERROR;
    // A user's quota resets only at Shanghai midnight; a pause or global limit can be lifted by an operator at
    // any time, so it holds only for the ordinary health window.
    if (freeError === USER_QUOTA_ERROR) {
      const day = shanghaiDayWindow(now.getTime());
      return record.lastFailureAt >= day.start && record.lastFailureAt < day.end ? freeError : undefined;
    }
    return now.getTime() - Date.parse(record.lastFailureAt) < HEALTH_WINDOW_MS ? freeError : undefined;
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
