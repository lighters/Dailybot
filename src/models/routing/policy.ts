import type { TaskRecord } from '../../contracts/domain.js';
import { delegationIntent } from '../../bots/delegation-intent.js';

export type Tier = 'strong' | 'fast' | 'economy';

export interface CatalogModel {
  providerId: string;
  modelId: string;
  name: string;
  reasoning: boolean;
  contextWindow: number;
  outputPrice: number | undefined;
  subscription: boolean;
}

export interface RouteCandidate {
  providerId: string;
  modelId: string;
  subscription: boolean;
  crossTier: boolean;
}

export interface ModelRoute {
  tier: Tier;
  candidates: RouteCandidate[];
  policyVersion: number;
  routedAt: string;
}

export interface HealthSnapshot {
  failures: Record<string, { lastFailureAt: string }>;
  needsReauth: ReadonlySet<string>;
}

export const ECONOMY_MAX_OUTPUT_PRICE = 2;
export const FAST_MAX_OUTPUT_PRICE = 15;
export const STRONG_MAX_OUTPUT_PRICE = 80;
export const HEALTH_WINDOW_MS = 15 * 60_000;
export const MAX_ROUTE_CANDIDATES = 3;
export const ROUTING_POLICY_VERSION = 1;

const CJK_CHARS_PER_TOKEN = 2;
const OTHER_CHARS_PER_TOKEN = 4;

export const AGGREGATOR_PROVIDERS: ReadonlySet<string> = new Set([
  'openrouter',
  'vercel-ai-gateway',
  'cloudflare-ai-gateway',
  'opencode',
  'opencode-go',
  'all',
  'radius',
  'together',
  'huggingface',
  'baseten',
  'fireworks',
  'github-copilot',
  'amazon-bedrock',
  'azure',
  'google-vertex',
]);

// Lower tier first, then higher: cheaper fallbacks are tried before more expensive ones.
const FILL_ORDER: Record<Tier, Tier[]> = {
  strong: ['fast', 'economy'],
  fast: ['economy', 'strong'],
  economy: ['fast', 'strong'],
};

export function tierOf(model: CatalogModel): Tier | undefined {
  const price = model.outputPrice;
  if (price === undefined) return model.reasoning ? 'strong' : 'fast';
  if (price > STRONG_MAX_OUTPUT_PRICE) return undefined;
  if (price <= ECONOMY_MAX_OUTPUT_PRICE) return 'economy';
  if (price <= FAST_MAX_OUTPUT_PRICE) return 'fast';
  return model.reasoning ? 'strong' : 'fast';
}

export function classifyTask(task: TaskRecord): Tier {
  if (task.origin === 'summary' || task.origin === 'reply') return 'economy';
  if (task.origin === 'delegation') return 'strong';
  const isMainHandoff = (task.origin ?? 'chat') === 'chat' && task.botSnapshot.isMain && delegationIntent(task.prompt);
  if (isMainHandoff && (task.delegationContext?.length ?? 0) > 0) return 'strong';
  if (task.capabilities?.web) return 'strong';
  return 'fast';
}

function tokensOf(text: string): number {
  const cjk = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const other = text.length - cjk;
  return cjk / CJK_CHARS_PER_TOKEN + other / OTHER_CHARS_PER_TOKEN;
}

export function estimateInputTokens(task: TaskRecord): number {
  const parts = [task.prompt, ...task.history.map((entry) => entry.content)];
  if (task.summarySnapshot) parts.push(task.summarySnapshot.content);
  for (const note of task.librarySnapshot ?? []) parts.push(note.title);
  for (const note of task.libraryContext ?? []) parts.push(note.title, note.content);
  return Math.ceil(tokensOf(parts.join('')));
}

function sameModelKey(modelId: string): string {
  const withoutPrefix = modelId.slice(modelId.indexOf('/') + 1);
  return withoutPrefix.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u, '').toLowerCase();
}

function dropShadowedAggregators(models: readonly CatalogModel[]): CatalogModel[] {
  const directKeys = new Set<string>();
  for (const model of models) {
    if (!AGGREGATOR_PROVIDERS.has(model.providerId)) directKeys.add(sameModelKey(model.modelId));
  }
  return models.filter((model) => {
    if (!AGGREGATOR_PROVIDERS.has(model.providerId)) return true;
    return !directKeys.has(sameModelKey(model.modelId));
  });
}

function rankTier(models: readonly CatalogModel[], health: HealthSnapshot, tier: Tier, now: Date): CatalogModel[] {
  const unhealthy = (model: CatalogModel): boolean => {
    const failure = health.failures[`${model.providerId}/${model.modelId}`];
    return failure !== undefined && now.getTime() - Date.parse(failure.lastFailureAt) < HEALTH_WINDOW_MS;
  };
  const direction = tier === 'strong' ? -1 : 1;
  const key = (model: CatalogModel): string => `${model.providerId}/${model.modelId}`;
  return models
    .filter((model) => tierOf(model) === tier)
    .sort((a, b) => {
      if (unhealthy(a) !== unhealthy(b)) return unhealthy(a) ? 1 : -1;
      if (a.subscription !== b.subscription) return a.subscription ? -1 : 1;
      const priceDiff = ((a.outputPrice ?? 0) - (b.outputPrice ?? 0)) * direction;
      if (priceDiff !== 0) return priceDiff;
      return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
    });
}

export function rankCandidates(
  models: readonly CatalogModel[],
  health: HealthSnapshot,
  tier: Tier,
  now: Date,
): RouteCandidate[] {
  const usable = dropShadowedAggregators(models.filter((model) => !health.needsReauth.has(model.providerId)));
  const candidates: RouteCandidate[] = [];
  for (const source of [tier, ...FILL_ORDER[tier]]) {
    for (const model of rankTier(usable, health, source, now)) {
      candidates.push({
        providerId: model.providerId,
        modelId: model.modelId,
        subscription: model.subscription,
        crossTier: source !== tier,
      });
    }
  }
  return candidates.slice(0, MAX_ROUTE_CANDIDATES);
}
