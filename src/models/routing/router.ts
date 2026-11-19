import type { Api, Model, Models } from '@earendil-works/pi-ai';
import type { TaskRecord } from '../../contracts/domain.js';
import type { ModelHealth } from './health.js';
import { MAGPIE_PROVIDER_ID, magpieOutputPrice } from '../magpie.js';
import {
  ROUTING_POLICY_VERSION,
  classifyTask,
  estimateInputTokens,
  rankCandidates,
  suitableForChat,
  type CatalogModel,
  type HealthSnapshot,
  type ModelPreference,
  type ModelRoute,
  type RouteCandidate,
  type Tier,
} from './policy.js';

const EXCLUDED_PROVIDERS: ReadonlySet<string> = new Set(['faux', 'dailybot']);
const TIERS: readonly Tier[] = ['strong', 'fast', 'economy'];
const UPGRADE_CONTEXT_RATIO = 0.7;

function selectable(model: CatalogModel, health: HealthSnapshot): boolean {
  return !health.needsReauth.has(model.providerId) && suitableForChat(model);
}

function outputPriceOf(model: Model<Api>): number | undefined {
  if (model.provider === MAGPIE_PROVIDER_ID) return magpieOutputPrice(model);
  const cost = model.cost;
  if (!cost) return undefined;
  if (cost.input === 0 && cost.output === 0) return undefined;
  return cost.output;
}

export class ModelRouter {
  private catalog: CatalogModel[] = [];
  private refreshGeneration = 0;
  private readonly models: Models;
  private readonly health: ModelHealth;
  private readonly now: () => Date;
  private readonly preference: () => ModelPreference | null;

  constructor(deps: { models: Models; health: ModelHealth; now?: () => Date; preference?: () => ModelPreference | null }) {
    this.models = deps.models;
    this.health = deps.health;
    this.now = deps.now ?? (() => new Date());
    this.preference = deps.preference ?? (() => null);
  }

  async refresh(signal?: AbortSignal): Promise<void> {
    const generation = ++this.refreshGeneration;
    try {
      const catalog = await this.load(signal);
      if (generation === this.refreshGeneration) this.catalog = catalog;
    } catch (error) {
      // Only the latest read may publish or invalidate the catalog.
      if (generation === this.refreshGeneration) this.catalog = [];
      throw error;
    }
  }

  private async load(signal?: AbortSignal): Promise<CatalogModel[]> {
    const options = { signal };
    const available = await this.models.getAvailable(undefined, options);
    const subscriptions = new Map<string, boolean>();
    const catalog: CatalogModel[] = [];
    for (const model of available) {
      if (EXCLUDED_PROVIDERS.has(model.provider)) continue;
      if (!subscriptions.has(model.provider)) {
        const check = await this.models.checkAuth(model.provider, options);
        const isSubscription = this.models.getProvider(model.provider)?.auth.oauth?.isSubscription === true;
        subscriptions.set(model.provider, check?.type === 'oauth' && isSubscription);
      }
      catalog.push({
        providerId: model.provider,
        modelId: model.id,
        name: model.name,
        reasoning: model.reasoning,
        contextWindow: model.contextWindow,
        outputPrice: outputPriceOf(model),
        subscription: subscriptions.get(model.provider) === true,
      });
    }
    return catalog;
  }

  selectableModels(): ModelPreference[] {
    const health = this.health.snapshot();
    return this.catalog.filter(model => selectable(model, health)).map(({ providerId, modelId }) => ({ providerId, modelId }));
  }

  private findSelectable(preference: ModelPreference, health: HealthSnapshot): CatalogModel | undefined {
    return this.catalog.find(model =>
      model.providerId === preference.providerId && model.modelId === preference.modelId && selectable(model, health));
  }

  route(task: TaskRecord): ModelRoute | undefined {
    const now = this.now();
    const health = this.health.snapshot();
    let tier = classifyTask(task);
    const preference = this.preference();
    if (preference) {
      const model = this.findSelectable(preference, health);
      return model && {
        tier,
        candidates: [{ ...preference, subscription: model.subscription, crossTier: false }],
        policyVersion: ROUTING_POLICY_VERSION,
        routedAt: now.toISOString(),
      };
    }
    if (tier === 'fast') {
      const first = rankCandidates(this.catalog, health, 'fast', now)[0];
      const firstModel = this.catalog.find((model) => model.providerId === first?.providerId && model.modelId === first.modelId);
      if (firstModel && estimateInputTokens(task) > firstModel.contextWindow * UPGRADE_CONTEXT_RATIO) tier = 'strong';
    }
    const candidates = rankCandidates(this.catalog, health, tier, now);
    // An empty route would freeze a task that can never run; unrouted tasks keep the simulation path.
    if (candidates.length === 0) return undefined;
    return {
      tier,
      candidates,
      policyVersion: ROUTING_POLICY_VERSION,
      routedAt: now.toISOString(),
    };
  }

  preview(): Record<Tier, RouteCandidate | undefined> {
    const now = this.now();
    const health = this.health.snapshot();
    const result: Record<Tier, RouteCandidate | undefined> = { strong: undefined, fast: undefined, economy: undefined };
    for (const tier of TIERS) result[tier] = rankCandidates(this.catalog, health, tier, now)[0];
    return result;
  }

  connected(): boolean {
    const preference = this.preference();
    if (preference) return this.findSelectable(preference, this.health.snapshot()) !== undefined;
    return Object.values(this.preview()).some((candidate) => candidate !== undefined);
  }
}
