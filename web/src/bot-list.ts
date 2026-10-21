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

/** The rail's dot: a past failure, only while the Bot is idle; work in progress is the avatar's ring instead. */
export function botStatus(activity?: BotActivity): { tone: 'failed'; label: string } | undefined {
  if (!activity || activity.running > 0 || !activity.lastFailed) return undefined;
  return { tone: 'failed', label: '上次任务失败' };
}

/** The rail's search: by shown name or role, ignoring case and spaces; the main assistant always stays. */
export function matchingBots<T extends Pick<BotDefinition, 'botId' | 'name' | 'purpose' | 'isMain'>>(
  bots: readonly T[],
  names: Record<string, string>,
  query: string
): T[] {
  const needle = query.replace(/\s+/gu, '').toLocaleLowerCase();
  if (!needle) return [...bots];
  const has = (text: string) => text.replace(/\s+/gu, '').toLocaleLowerCase().includes(needle);
  return bots.filter(bot => bot.isMain || has(names[bot.botId] ?? bot.name) || has(bot.purpose));
}

