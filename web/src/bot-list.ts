import type { BotActivity, BotDefinition } from '../../src/contracts/domain';

// Two Bots with one name are told apart by creation order, so the label stays stable as others are added.
export function sidebarNames(bots: readonly BotDefinition[]): Record<string, string> {
  const byName = new Map<string, BotDefinition[]>();
  for (const bot of bots) byName.set(bot.name, [...(byName.get(bot.name) ?? []), bot]);
  const names: Record<string, string> = {};
  for (const [name, group] of byName) {
    const ordered = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.botId.localeCompare(b.botId));
    ordered.forEach((bot, index) => { names[bot.botId] = index === 0 ? name : `${name} · ${index + 1}`; });
  }
  return names;
}

export function botStatus(activity?: BotActivity): { tone: 'running' | 'failed'; label: string } | undefined {
  if (!activity) return undefined;
  if (activity.running > 0) return { tone: 'running', label: '正在处理' };
  if (activity.lastFailed) return { tone: 'failed', label: '上次任务失败' };
  return undefined;
}
