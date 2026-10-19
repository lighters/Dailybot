import { Fragment, useState } from 'react';
import type { BotActivity, BotDefinition } from '../../src/contracts/domain';
import { AccountMenu } from './AccountMenu';
import { botStatus, sidebarNames } from './bot-list';
import { Avatar } from './ChatMessages';
import { Icon } from './icons';
import type { ModelStatus } from './ModelStatusNote';
import type { Theme } from './theme';

type SidebarProps = {
  bots: BotDefinition[];
  activity: Record<string, BotActivity>;
  selected: string;
  open: boolean;
  showAll: boolean;
  status: ModelStatus;
  theme: Theme;
  onSelect: (botId: string) => void;
  onCreate: () => void;
  onToggleShowAll: () => void;
  onOpenModels: () => void;
  onOpenDevices: () => void;
  onCycleTheme: () => void;
};

// Main assistant first, then pinned Bots; hidden and archived ones only when asked for.
function visibleBots(bots: readonly BotDefinition[], showAll: boolean): BotDefinition[] {
  return bots
    .filter(bot => showAll || (!bot.hidden && bot.status !== 'archived'))
    .sort((a, b) => Number(b.isMain) - Number(a.isMain) || Number(b.pinned) - Number(a.pinned));
}

export function Sidebar(props: SidebarProps) {
  const { bots, activity, selected, showAll } = props;
  const names = sidebarNames(bots);
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <nav className={`sidebar ${props.open ? 'open' : ''}`} aria-label="Bot 列表">
      <div className="bot-list">
        {visibleBots(bots, showAll).map((bot, index, list) => {
          const name = names[bot.botId] ?? bot.name;
          const status = botStatus(activity[bot.botId]);
          const described = status ? `${name}，${status.label}` : name;
          // The main assistant sits apart from the specialists, as in Grok Bot and Cue.
          const divided = bot.isMain && index < list.length - 1;
          return (
            <Fragment key={bot.botId}>
            <button
              className={`bot-item ${selected === bot.botId ? 'selected' : ''}`}
              onClick={() => props.onSelect(bot.botId)}
              title={`${described}\n${bot.purpose}`}
              aria-label={`打开 ${described}`}
              aria-current={selected === bot.botId ? 'page' : undefined}
            >
              <Avatar bot={bot}/><span className="bot-item-text">{name}</span>
              {bot.pinned && <span className="pin" aria-label="已置顶"/>}
              {status && <span className={`bot-status ${status.tone}`} aria-hidden="true"/>}
            </button>
            {divided && <hr className="rail-divider"/>}
            </Fragment>
          );
        })}
      </div>
      <button className="rail-button new-bot" title="新建助手" aria-label="新建助手" onClick={props.onCreate}>
        <Icon name="plus"/>
      </button>
      <AccountMenu
        status={props.status}
        open={menuOpen}
        showAll={showAll}
        theme={props.theme}
        onToggle={() => setMenuOpen(!menuOpen)}
        onClose={() => setMenuOpen(false)}
        onOpenModels={props.onOpenModels}
        onOpenDevices={props.onOpenDevices}
        onToggleShowAll={props.onToggleShowAll}
        onCycleTheme={props.onCycleTheme}
      />
    </nav>
  );
}
