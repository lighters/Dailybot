import {
  Fragment, useCallback, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { BotActivity, BotDefinition } from '../../src/contracts/domain';
import type { GroupListing } from '../../src/contracts/group-chat';
import { shortcutKeys, type ShortcutAction } from '../../src/contracts/shortcuts';
import { GroupMark } from './GroupMark';
import { AccountMenu } from './AccountMenu';
import { matchingBots, rosterStatus, sidebarNames, type RailAction } from './bot-list';
import { Avatar } from './ChatMessages';
import { Icon } from './icons';
import { useFocusRescue, useModal } from './modal';
import { useDismiss } from './popover';
import type { ModelStatus } from './ModelStatusNote';
import { presenceOf, presenceText, useNow } from './presence';
import { PresenceTip, usePresenceTip } from './PresenceTip';
import { RailMenu, type MenuPoint } from './RailMenu';
import type { SettingsSectionId } from './settings-hash';
import type { Theme } from './theme';

type SidebarProps = {
  theme?: Theme;
  onTheme?: (theme: Theme) => void;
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
  /** Groups follow the assistants; a group is selected as `group:<groupId>`. */
  groups?: GroupListing[];
  onCreateGroup: () => void;
  onOpenSettings: (section: SettingsSectionId) => void;
  /** 成果 spans every assistant, so its entry is a global rail item (Design.md 入口清单). */
  resultsOpen: boolean;
  unreadResults: number;
  onOpenResults: () => void;
  /** 待处理 (R4-07): cards waiting on the user across chats. */
  pendingPanelOpen: boolean;
  pendingCount: number;
  /** Cards already loaded by the app; group cards belong to their group chat, not a Bot's own chat. */
  pendingItems?: readonly { botId: string; groupId?: string }[];
  onOpenPending: () => void;
  goalsOpen: boolean;
  onPrepareGoals?: () => void;
  onOpenGoals: () => void;
  /** Pin, hide, archive (asked first) or restore; shared with 编辑助手, which reports its own failure. */
  onBotAction: (bot: BotDefinition, action: Exclude<RailAction, 'copy-link'>) => void;
  /** The desktop rail shows names; owned by the app so ⌘B can toggle it too (useRailExpanded). */
  expanded: boolean;
  onToggleExpanded: () => void;
  onCloseNav?: () => void;
  /** ⌘K focuses the search. */
  searchRef: RefObject<HTMLInputElement | null>;
  /** Shortcut hints read ⌘ on a Mac and Ctrl elsewhere. */
  mac: boolean;
};

// Held this long, a touch opens the menu, as a right-click does with a mouse.
const LONG_PRESS_MS = 500;
// A finger that moves further than this is scrolling the list, not holding an assistant.
const LONG_PRESS_SLOP = 10;
const LONG_PRESS_GAP = 4;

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

/** Whether the desktop rail shows names, remembered per browser; the rail's button and ⌘B both toggle it. */
export function useRailExpanded(): [boolean, (expanded: boolean) => void] {
  const [expanded, setExpanded] = useState(storedExpanded);
  const change = useCallback((next: boolean) => {
    setExpanded(next);
    storeExpanded(next);
  }, []);
  return [expanded, change];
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
  pending: number;
  selected: boolean;
  now: Date;
  menuOpen: boolean;
  onSelect: () => void;
  onMenu: (point: MenuPoint, opener: HTMLElement) => void;
};

/** Right-click, the context-menu key or Shift+F10, and a long press on touch all open the assistant's menu. */
function useMenuTrigger(onMenu: (point: MenuPoint, opener: HTMLElement) => void) {
  const press = useRef<{ timer: number; x: number; y: number }>(undefined);
  // A long press that opened the menu must not also select the assistant when the finger lifts.
  const swallowClick = useRef(false);
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = undefined;
  };
  return {
    swallowClick,
    handlers: {
      onContextMenu: (event: MouseEvent<HTMLElement>) => {
        event.preventDefault();
        cancel();
        onMenu({ x: event.clientX, y: event.clientY }, event.currentTarget);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        // A long press that no click followed (iOS) must not swallow the next Enter.
        swallowClick.current = false;
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        onMenu({ x: box.right, y: box.top }, event.currentTarget);
      },
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        swallowClick.current = false;
        if (event.pointerType !== 'touch') return;
        const { clientX: x, clientY: y } = event;
        const item = event.currentTarget;
        const timer = window.setTimeout(() => {
          press.current = undefined;
          swallowClick.current = true;
          // Under the held assistant rather than under the finger, so its name stays in sight.
          onMenu({ x, y: item.getBoundingClientRect().bottom + LONG_PRESS_GAP }, item);
        }, LONG_PRESS_MS);
        press.current = { timer, x, y };
      },
      onPointerMove: (event: PointerEvent) => {
        const at = press.current;
        if (at && Math.hypot(event.clientX - at.x, event.clientY - at.y) > LONG_PRESS_SLOP) cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
    },
  };
}

/**
 * One assistant in the rail. Its avatar wears the presence ring while it works; hovering or focusing shows the
 * name and what it is on, which also form the accessible name (Design.md 在场感).
 */
function RailBot({ bot, name, activity, unread, pending, selected, now, menuOpen, onSelect, onMenu }: RailBotProps) {
  const presence = presenceOf(activity);
  const text = presenceText(name, activity, now);
  const status = rosterStatus(activity);
  const role = bot.isMain ? '主助手' : '专业助手';
  const label = status?.label ?? (pending > 0 ? '等你处理' : role);
  const attention = [pending > 0 ? `${pending} 件待处理` : '', unread > 0 ? `${unread} 条未读结果` : ''].filter(Boolean);
  const tip = usePresenceTip<HTMLButtonElement>();
  const trigger = useMenuTrigger(onMenu);
  const described = [
    text?.headline ?? name,
    !text && label !== role ? label : '',
    role,
    bot.purpose,
    activity?.running ? `${activity.running} 项任务` : '',
    pending > 0 ? `${pending} 件待处理` : '',
    unread > 0 ? `${unread} 条未查看的计划结果` : '',
  ].filter(Boolean).join('，');
  const detail = [text?.detail ?? bot.purpose, ...attention].filter(Boolean).join(' · ');
  const headline = text?.headline ?? (label === role ? name : `${name}，${label}`);
  const dot = status?.tone === 'failed' ? 'bot-status failed' : pending > 0 ? 'bot-status pending' : unread > 0 ? 'bot-unread' : '';
  return (
    <>
      <button
        className={`bot-item ${selected ? 'selected' : ''}`}
        data-bot-id={bot.botId}
        onClick={() => {
          if (!trigger.swallowClick.current) onSelect();
          trigger.swallowClick.current = false;
        }}
        aria-label={`打开 ${described}`}
        aria-current={selected ? 'page' : undefined}
        data-focus-fallback={selected ? '' : undefined}
        aria-keyshortcuts="Shift+F10"
        ref={tip.ref}
        {...tip.handlers}
        {...trigger.handlers}
      >
        <Avatar bot={bot} presence={presence}/>
        <span className="bot-item-summary" aria-hidden="true">
          <span className="bot-item-text">{name}</span>
          <span className={`bot-item-status${status?.tone ? ` ${status.tone}` : ''}`}>{label}</span>
          {attention.length > 0 && <span className="bot-item-attention">{attention.join(' · ')}</span>}
        </span>
        {bot.pinned && <span className="pin" aria-label="已置顶"/>}
        {dot && <span className={dot} aria-hidden="true"/>}
      </button>
      {tip.anchor && !menuOpen && <PresenceTip anchor={tip.anchor} side="right" headline={headline} detail={detail}/>}
    </>
  );
}

type ShortcutKeys = { hint: string; aria: string };
type MenuItemProps = { icon: 'bot' | 'users'; label: string; hint: string; keys?: ShortcutKeys; onClick: () => void };

function NewMenuItem({ icon, label, hint, keys, onClick }: MenuItemProps) {
  return (
    <button type="button" role="menuitem" aria-keyshortcuts={keys?.aria} onClick={onClick}>
      <Icon name={icon}/>
      <span className="menu-text"><strong>{label}</strong><small>{hint}</small></span>
    </button>
  );
}

/** 新建's two destinations: one control in the rail, one item for each (Design.md 入口清单). */
type RailNewMenuProps = { newAssistantKeys?: ShortcutKeys; onCreateBot: () => void; onCreateGroup: () => void };

/** ⌘N opens 新建助手 directly, without the menu; the item names the shortcut (Design.md 快捷键). */
export function RailNewMenu({ newAssistantKeys, onCreateBot, onCreateGroup }: RailNewMenuProps) {
  const hint = newAssistantKeys ? `名字或职责即可开始 · ${newAssistantKeys.hint}` : '名字或职责即可开始';
  return (
    <div className="composer-menu-list rail-new-menu" role="menu" aria-label="新建">
      <NewMenuItem icon="bot" label="新建助手" hint={hint} keys={newAssistantKeys} onClick={onCreateBot}/>
      <NewMenuItem icon="users" label="新建群聊" hint="把几位助手拉进一个对话" onClick={onCreateGroup}/>
    </div>
  );
}

function RailNew({ labelled, newAssistantKeys, onCreateBot, onCreateGroup }: { labelled: boolean } & RailNewMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, () => setOpen(false));
  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <div className="rail-new-root" ref={root}>
      <button
        className="rail-button rail-new"
        title="新建助手或群聊"
        aria-label="新建"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="plus"/>{labelled && <span className="rail-label">新建</span>}
      </button>
      {open && (
        <RailNewMenu newAssistantKeys={newAssistantKeys} onCreateBot={choose(onCreateBot)} onCreateGroup={choose(onCreateGroup)}/>
      )}
    </div>
  );
}

type RailGroupProps = { listing: GroupListing; selected: boolean; onSelect: () => void };

/** One group in the rail: its 2×2 mark, ringed while a message is being answered; named like the assistants. */
function RailGroup({ listing, selected, onSelect }: RailGroupProps) {
  const count = listing.members.length + 1;
  const busy = listing.busy ? '，有助手正在回复' : '';
  return (
    <button
      className={`bot-item group-item ${selected ? 'selected' : ''}`}
      onClick={onSelect}
      title={`${listing.group.name} · ${count} 位成员`}
      aria-label={`打开群聊 ${listing.group.name}，${count} 位成员${busy}`}
      aria-current={selected ? 'page' : undefined}
      data-focus-fallback={selected ? '' : undefined}
    >
      <GroupMark listing={listing} busy={listing.busy}/>
      <span className="bot-item-text">{listing.group.name}</span>
    </button>
  );
}

function RailSurface({ open, onClose, children }: { open: boolean; onClose?: () => void; children: ReactNode }) {
  return open ? <RailDialog onClose={onClose}>{children}</RailDialog> : <>{children}</>;
}

function RailDialog({ onClose, children }: { onClose?: () => void; children: ReactNode }) {
  const modal = useModal<HTMLDivElement>(onClose, { wrapTab: true });
  return <div ref={modal} role="dialog" aria-modal="true" aria-label="Bot 列表" style={{ display: 'contents' }}>
    <button className="nav-scrim" aria-label="关闭 Bot 列表" onClick={onClose}/>
    {children}
  </div>;
}

export function Sidebar(props: SidebarProps) {
  const { bots, activity, unseen, selected, showAll, expanded } = props;
  const names = sidebarNames(bots);
  const pendingByBot: Record<string, number> = {};
  for (const item of props.pendingItems ?? []) {
    if (!item.groupId) pendingByBot[item.botId] = (pendingByBot[item.botId] ?? 0) + 1;
  }
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<{ botId: string; point: MenuPoint; opener: HTMLElement }>();
  const nav = useRef<HTMLElement>(null);
  // An assistant hidden or archived from its own menu leaves the rail after the refresh; focus goes to the open one.
  useFocusRescue(nav);
  const menuBot = menu && bots.find(bot => bot.botId === menu.botId);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  function act(bot: BotDefinition, action: RailAction) {
    closeMenu();
    if (action !== 'copy-link') props.onBotAction(bot, action);
  }
  const now = useNow(Object.values(activity).some(entry => Boolean(entry.current)), props.now);
  // Names are shown in the expanded rail and in the phone drawer, so that is where they can be searched.
  const searchable = expanded || props.open;
  // The phone drawer is as wide as the expanded rail, so its actions are named like the assistants above them.
  const labelled = expanded || props.open;
  const shown = matchingBots(visibleBots(bots, showAll), names, searchable ? query : '');
  // Archived groups keep their messages but leave the rail, like archived assistants unless all are shown.
  const groups = (props.groups ?? []).filter(listing => showAll || listing.group.status === 'active')
    .filter(listing => !searchable || !query.trim() || listing.group.name.includes(query.trim()));
  const keys = (action: ShortcutAction) => shortcutKeys(action, props.mac);
  return (
    <RailSurface open={props.open} onClose={props.onCloseNav}>
    <nav ref={nav} className={`sidebar ${props.open ? 'open' : ''} ${expanded ? 'expanded' : ''}`} aria-label="Bot 列表">
      <button
        className="rail-button rail-toggle"
        title={props.open ? '关闭 Bot 列表（Esc）'
          : `${expanded ? '收起助手列表' : '展开助手列表，显示完整名称'}（${keys('toggle-sidebar').hint}）`}
        aria-label={props.open ? '关闭 Bot 列表' : expanded ? '收起助手列表' : '展开助手列表'}
        aria-keyshortcuts={props.open ? 'Escape' : keys('toggle-sidebar').aria}
        aria-pressed={expanded}
        autoFocus={props.open}
        onClick={props.open ? props.onCloseNav : props.onToggleExpanded}
      >
        <Icon name={props.open ? 'close' : 'menu'}/>{expanded && !props.open && <span className="rail-label">收起</span>}
      </button>
      {searchable && (
        <input
          ref={props.searchRef}
          className="rail-search"
          type="search"
          placeholder="搜索助手"
          aria-label="搜索助手"
          aria-keyshortcuts={keys('search-assistants').aria}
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
              pending={pendingByBot[bot.botId] ?? 0}
              selected={selected === bot.botId}
              now={now}
              menuOpen={menu?.botId === bot.botId}
              onSelect={() => props.onSelect(bot.botId)}
              onMenu={(point, opener) => setMenu({ botId: bot.botId, point, opener })}
            />
            {/* The main assistant sits apart from the specialists, as in Grok Bot and Cue. */}
            {bot.isMain && index < list.length - 1 && <hr className="rail-divider"/>}
          </Fragment>
        ))}
        {groups.length > 0 && <hr className="rail-divider"/>}
        {groups.map(listing => (
          <RailGroup
            key={listing.group.groupId}
            listing={listing}
            selected={selected === `group:${listing.group.groupId}`}
            onSelect={() => props.onSelect(`group:${listing.group.groupId}`)}
          />
        ))}
      </div>
      <RailNew
        labelled={labelled}
        newAssistantKeys={keys('new-assistant')}
        onCreateBot={props.onCreate}
        onCreateGroup={props.onCreateGroup}
      />
      <button
        className="rail-button rail-pending"
        title="等你决定的卡片"
        aria-label={props.pendingCount ? `待处理，${props.pendingCount} 件` : '待处理'}
        aria-pressed={props.pendingPanelOpen}
        onClick={props.onOpenPending}
      >
        <Icon name="inbox"/>{labelled && <span className="rail-label">待处理</span>}
        {Boolean(props.pendingCount) && <span className="rail-count" aria-hidden="true">{props.pendingCount}</span>}
      </button>
      <button
        className="rail-button rail-goals"
        title="你交代要持续推进的事"
        aria-label="目标"
        aria-pressed={props.goalsOpen}
        onPointerEnter={props.onPrepareGoals}
        onFocus={props.onPrepareGoals}
        onClick={props.onOpenGoals}
      >
        <Icon name="target"/>{labelled && <span className="rail-label">目标</span>}
      </button>
      <button
        className="rail-button rail-results"
        title="成果与计划结果"
        aria-label={props.unreadResults ? `成果，${props.unreadResults} 条未查看的计划结果` : '成果'}
        aria-pressed={props.resultsOpen}
        onClick={props.onOpenResults}
      >
        <Icon name="file"/>{labelled && <span className="rail-label">成果</span>}
        {props.unreadResults > 0 && <span className="rail-unread" aria-hidden="true"/>}
      </button>
      <button
        className="rail-button rail-market"
        title="插件市场 · 连接应用与添加技能"
        aria-label="插件市场"
        onClick={() => props.onOpenSettings('connections')}
      >
        <Icon name="link"/>{labelled && <span className="rail-label">插件市场</span>}
      </button>
      <hr className="rail-divider"/>
      <AccountMenu
        labelled={labelled}
        theme={props.theme}
        onTheme={props.onTheme}
        status={props.status}
        open={menuOpen}
        onToggle={() => setMenuOpen(!menuOpen)}
        onClose={() => setMenuOpen(false)}
        onOpenSettings={props.onOpenSettings}
      />
      {/* On the body: the phone drawer slides with a transform, which would carry anything fixed inside it. */}
      {menu && menuBot && createPortal(
        <RailMenu
          key={menu.botId}
          bot={menuBot}
          name={names[menuBot.botId] ?? menuBot.name}
          point={menu.point}
          canCopy={Boolean(globalThis.navigator?.clipboard)}
          opener={menu.opener}
          onAction={action => act(menuBot, action)}
          onClose={closeMenu}
        />,
        document.body,
      )}
    </nav>
    </RailSurface>
  );
}
