import type { BotActivity, BotDefinition } from '../../src/contracts/domain';
import { botStatus, sidebarNames } from './bot-list';
import { Avatar } from './ChatMessages';
import { Icon } from './icons';

type SidebarProps = {
  bots: BotDefinition[];
  activity: Record<string, BotActivity>;
  selected: string;
  open: boolean;
  showAll: boolean;
  liveMode: boolean;
  calls: number;
  onSelect: (botId: string) => void;
  onCreate: () => void;
  onToggleShowAll: () => void;
  onOpenModels: () => void;
  onOpenGuide: () => void;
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
  const archiveLabel = showAll ? '显示活跃 Bot' : '显示隐藏与归档的 Bot';
  return (
    <nav className={`sidebar ${props.open ? 'open' : ''}`} aria-label="Bot 列表">
      <button className="brand" title="Dailybot · 使用指南" aria-label="打开 Dailybot 使用指南" onClick={props.onOpenGuide}>
        <Icon name="spark"/>
      </button>
      <div className="bot-list">
        {visibleBots(bots, showAll).map(bot => {
          const name = names[bot.botId] ?? bot.name;
          const status = botStatus(activity[bot.botId]);
          const described = status ? `${name}，${status.label}` : name;
          return (
            <button
              className={`bot-item ${selected === bot.botId ? 'selected' : ''}`}
              key={bot.botId}
              onClick={() => props.onSelect(bot.botId)}
              title={`${described}\n${bot.purpose}`}
              aria-label={`打开 ${described}`}
              aria-current={selected === bot.botId ? 'page' : undefined}
            >
              <Avatar bot={bot}/><span className="bot-item-text">{name}</span>
              {bot.pinned && <span className="pin" aria-label="已置顶"/>}
              {status && <span className={`bot-status ${status.tone}`} aria-hidden="true"/>}
            </button>
          );
        })}
      </div>
      <button className="rail-button new-bot" title="新建 Bot" aria-label="新建 Bot" onClick={props.onCreate}>
        <Icon name="plus"/>
      </button>
      <div className="sidebar-footer">
        <button
          className="rail-button"
          title={archiveLabel}
          aria-label={archiveLabel}
          aria-pressed={showAll}
          onClick={props.onToggleShowAll}
        ><Icon name="archive"/></button>
        <button
          className={`rail-button connection-button ${props.liveMode ? 'is-connected' : ''}`}
          title={`连接模型 · ${props.calls} 次请求`}
          aria-label="连接模型"
          onClick={props.onOpenModels}
        ><Icon name="settings"/><span className="connection-dot"/></button>
        <button className="account-avatar" title="使用指南" aria-label="打开使用指南" onClick={props.onOpenGuide}>?</button>
      </div>
    </nav>
  );
}
