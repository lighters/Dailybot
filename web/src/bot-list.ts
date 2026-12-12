import type { BotActivity, BotDefinition } from '../../src/contracts/domain';

/** Polls and tool steps change activity independently. Keep the history's inputs stable only for identical JSON definitions. */
export function retainBotList(previous: BotDefinition[], next: BotDefinition[]): BotDefinition[] {
  return previous.length === next.length && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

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

/** A short roster label derived from the same task projection as the avatar and failure dot. */
export function rosterStatus(activity?: BotActivity): { label: string; tone?: 'failed' } | undefined {
  const current = activity?.current;
  if (current?.status === 'queued') return { label: '排队中' };
  if (current || (activity?.running ?? 0) > 0) return { label: `正在${current?.step ?? '处理'}` };
  return botStatus(activity);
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


export type RailAction = 'pin' | 'unpin' | 'copy-link' | 'hide' | 'show' | 'archive' | 'restore';
interface RailMenuItem { action: RailAction; label: string; danger?: true }

/**
 * The avatar's right-click menu, after Grok Bot's, holding only what the host can do: pin, hide and archive are the
 * same calls as 编辑助手, and the link is the `#open/` one notifications use. The main assistant always leads the rail
 * and cannot be hidden or archived; one being archived takes no changes until it is done.
 */
export function railMenuItems(bot: BotDefinition, canCopy: boolean): RailMenuItem[] {
  const active = bot.status === 'active';
  const own = !bot.isMain;
  const items: (RailMenuItem | false)[] = [
    own && active && (bot.pinned ? { action: 'unpin', label: '取消置顶' } : { action: 'pin', label: '置顶' }),
    canCopy && { action: 'copy-link', label: '复制链接' },
    own && active && (bot.hidden ? { action: 'show', label: '在列表中显示' } : { action: 'hide', label: '从列表隐藏' }),
    own && active && { action: 'archive', label: '归档', danger: true },
    own && bot.status === 'archived' && { action: 'restore', label: '恢复' },
  ];
  return items.filter(item => item !== false);
}
