import type { TaskRecord } from '../../src/contracts/domain';

type Usage = NonNullable<TaskRecord['modelUsage']>;

export const TIER_LABELS: Record<Usage['tier'], string> = {
  strong: '强力',
  fast: '快速',
  economy: '经济',
};

const FALLBACK_REASONS: Record<Usage['fallbacks'][number]['reason'], string> = {
  auth: '授权失效',
  network: '网络错误',
  rate_limit: '限流',
  server_error: '服务异常',
  model_unavailable: '模型不可用',
  unsupported_feature: '功能不支持',
  context_overflow: '内容过长',
  free_quota: '免费额度用完',
};

function usageText(usage: Usage): string {
  const parts = [`${usage.modelId} · ${TIER_LABELS[usage.tier]}`];
  if (usage.crossTier) parts.push('跨档');
  const [first] = usage.fallbacks;
  if (first) parts.push(`已降级 ${usage.fallbacks.length} 次（${FALLBACK_REASONS[first.reason]}）`);
  return parts.join(' · ');
}

export function ModelUsageBadge({ usage }: { usage?: TaskRecord['modelUsage'] }) {
  if (!usage) return null;
  return <small className="model-usage-badge">{usageText(usage)}</small>;
}
