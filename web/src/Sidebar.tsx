import { Fragment, useState } from 'react';
import type { BotActivity, BotDefinition } from '../../src/contracts/domain';
import { AccountMenu } from './AccountMenu';
import { botStatus, matchingBots, sidebarNames } from './bot-list';
import { Avatar } from './ChatMessages';
import { Icon } from './icons';
import type { ModelStatus } from './ModelStatusNote';
import { presenceOf, presenceText, useNow } from './presence';
import { PresenceTip, usePresenceTip } from './PresenceTip';
import type { SettingsSectionId } from './settings-hash';

type SidebarProps = {
  bots: BotDefinition[];
  activity: Record<string, BotActivity>;
  /** Plan results per Bot that nobody has opened yet, whatever happened to their system notification. */
  unseen: Record<string, number>;
  selected: string;
  open: boolean;
  showAll: boolean;
  status: ModelStatus;
  /** Fixed in tests; otherwise the rail ticks while any assistant works. */
  now?: Date;
  onSelect: (botId: string) => void;
  onCreate: () => void;
  onOpenSettings: (section: SettingsSectionId) => void;
  /** 成果 spans every assistant, so its entry is a global rail item (Design.md 入口清单). */
  resultsOpen: boolean;
  unreadResults: number;
  onOpenResults: () => void;
};

const RAIL_KEY = 'dailybot.rail';

// A per-viewer convenience: storage may be unavailable (private window), and then the rail starts collapsed.
function storedExpanded(): boolean {
  try {
    return globalThis.localStorage?.getItem(RAIL_KEY) === 'expanded';
  } catch {
    return false;
  }
}

function storeExpanded(expanded: boolean) {
  try {
    globalThis.localStorage?.setItem(RAIL_KEY, expanded ? 'expanded' : 'collapsed');
  } catch {
    // Not remembered; the rail still toggles for this visit.
  }
}

// Main assistant first, then pinned Bots; hidden and archived ones only when asked for.
function visibleBots(bots: readonly BotDefinition[], showAll: boolean): BotDefinition[] {
  return bots
    .filter(bot => showAll || (!bot.hidden && bot.status !== 'archived'))
    .sort((a, b) => Number(b.isMain) - Number(a.isMain) || Number(b.pinned) - Number(a.pinned));
}

type RailBotProps = {
  bot: BotDefinition;
  name: string;
  activity?: BotActivity;
  unread: number;
  selected: boolean;
  now: Date;
  onSelect: () => void;
};

/**
 * One assistant in the rail. Its avatar wears the presence ring while it works; hovering or focusing shows the
 * name and what it is on, which also form the accessible name (Design.md 在场感).
 */
function RailBot({ bot, name, activity, unread, selected, now, onSelect }: RailBotProps) {
  const presence = presenceOf(activity);
  const text = presenceText(name, activity, now);
  const status = botStatus(activity);
  const tip = usePresenceTip<HTMLButtonElement>();
  const described = [text?.headline ?? name, status?.label, unread ? `${unread} 条未查看的计划结果` : '']
    .filter(Boolean)
    .join('，');
  const detail = text?.detail ?? [status?.label, bot.purpose].filter(Boolean).join(' · ');
  return (
    <>
      <button
        className={`bot-item ${selected ? 'selected' : ''}`}
        onClick={onSelect}
        aria-label={`打开 ${described}`}
        aria-current={selected ? 'page' : undefined}
        ref={tip.ref}
        {...tip.handlers}
      >
        <Avatar bot={bot} presence={presence}/><span className="bot-item-text">{name}</span>
        {bot.pinned && <span className="pin" aria-label="已置顶"/>}
        {status && <span className={`bot-status ${status.tone}`} aria-hidden="true"/>}
        {unread > 0 && !status && <span className="bot-unread" aria-hidden="true"/>}
      </button>
      {tip.anchor && <PresenceTip anchor={tip.anchor} side="right" headline={text?.headline ?? name} detail={detail}/>}
    </>
  );
}

export function Sidebar(props: SidebarProps) {
  const { bots, activity, unseen, selected, showAll } = props;
  const names = sidebarNames(bots);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState(storedExpanded);
  const [query, setQuery] = useState('');
  const now = useNow(Object.values(activity).some(entry => Boolean(entry.current)), props.now);
  // Names are shown in the expanded rail and in the phone drawer, so that is where they can be searched.
  const searchable = expanded || props.open;
  // The phone drawer is as wide as the expanded rail, so its actions are named like the assistants above them.
  const labelled = expanded || props.open;
  const shown = matchingBots(visibleBots(bots, showAll), names, searchable ? query : '');
  const toggle = () => {
    setExpanded(!expanded);
    storeExpanded(!expanded);
  };
  return (
    <nav className={`sidebar ${props.open ? 'open' : ''} ${expanded ? 'expanded' : ''}`} aria-label="Bot 列表">
      {searchable && (
        <input
          className="rail-search"
          type="search"
          placeholder="搜索助手"
          aria-label="搜索助手"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      )}
      <div className="bot-list">
        {searchable && query.trim() && shown.length === 1 && <p className="rail-empty">没有找到其他助手</p>}
        {shown.map((bot, index, list) => (
          <Fragment key={bot.botId}>
            <RailBot
              bot={bot}
              name={names[bot.botId] ?? bot.name}
              activity={activity[bot.botId]}
              unread={unseen[bot.botId] ?? 0}
              selected={selected === bot.botId}
              now={now}
              onSelect={() => props.onSelect(bot.botId)}
            />
            {/* The main assistant sits apart from the specialists, as in Grok Bot and Cue. */}
            {bot.isMain && index < list.length - 1 && <hr className="rail-divider"/>}
          </Fragment>
        ))}
      </div>
      <button className="rail-button new-bot" title="新建助手" aria-label="新建助手" onClick={props.onCreate}>
        <Icon name="plus"/>{labelled && <span className="rail-label">新建助手</span>}
      </button>
      <button
        className="rail-button rail-results"
        title="成果与计划结果"
        aria-label={props.unreadResults ? `成果，${props.unreadResults} 条未查看的计划结果` : '成果'}
        aria-pressed={props.resultsOpen}
        onClick={props.onOpenResults}
      >
        <Icon name="archive"/>{labelled && <span className="rail-label">成果</span>}
        {props.unreadResults > 0 && <span className="rail-unread" aria-hidden="true"/>}
      </button>
      <button
        className="rail-button rail-toggle"
        title={expanded ? '收起助手列表' : '展开助手列表，显示完整名称'}
        aria-label={expanded ? '收起助手列表' : '展开助手列表'}
        aria-pressed={expanded}
        onClick={toggle}
      >
        <Icon name="panel"/>{expanded && <span className="rail-label">收起</span>}
      </button>
      <AccountMenu
        status={props.status}
        open={menuOpen}
        onToggle={() => setMenuOpen(!menuOpen)}
        onClose={() => setMenuOpen(false)}
        onOpenSettings={props.onOpenSettings}
      />
    </nav>
  );
}
