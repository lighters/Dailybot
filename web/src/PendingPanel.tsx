import type { BotDefinition } from '../../src/contracts/domain';
import type { PendingItem } from '../../src/tasks/pending';
import type { GroupListing } from '../../src/contracts/group-chat';
import { Icon } from './icons';

type PendingPanelProps = {
  items: PendingItem[];
  bots: BotDefinition[];
  groups: GroupListing[];
  onOpen: (item: PendingItem) => void;
};

const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

/**
 * A row opens the original card or plan. Decisions are made only at their source.
 */
export function PendingPanel({ items, bots, groups, onOpen }: PendingPanelProps) {
  // One heading per chat, keyed by id: two assistants may share a name.
  const chatOf = (item: PendingItem) => item.groupId ? `group:${item.groupId}` : `bot:${item.botId}`;
  const nameOf = (item: PendingItem) => item.groupId
    ? `群聊《${groups.find(g => g.group.groupId === item.groupId)?.group.name ?? '群聊'}》`
    : bots.find(bot => bot.botId === item.botId)?.name ?? '已删除的助手';
  const chats = [...new Map(items.map(item => [chatOf(item), nameOf(item)])).entries()];
  return (
    <section className="task-panel pending-panel" aria-label="待处理列表">
      <p className="pending-intro">点一项回到原聊天或计划，查看详情并处理。</p>
      {items.length === 0 && <p className="results-empty">现在没有等你决定的事。</p>}
      {chats.map(([chat, name]) => (
        <div key={chat} className="pending-group">
          <h3>{name}</h3>
          {items.filter(item => chatOf(item) === chat).map(item => (
            <article key={`${item.kind}:${item.id}`} className="result-entry pending-card">
              <button className="result-open" onClick={() => onOpen(item)}>
                <span className="pending-card-state"><Icon name="calendar"/>{item.kind === 'routine' ? '计划已暂停' : '等你决定'}</span>
                <strong>{item.summary}</strong>
                <span>{item.label} · {time(item.createdAt)}</span>
                <span className="pending-return">{item.kind === 'routine' ? '查看原计划' : '回到原聊天'}<Icon name="arrow"/></span>
              </button>
            </article>
          ))}
        </div>
      ))}
    </section>
  );
}
