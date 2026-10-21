import type { InboxItem } from '../../src/contracts/inbox';

type InboxPanelProps = {
  items: InboxItem[];
  bots: { botId: string; name: string }[];
  onOpen: (item: InboxItem) => void;
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** When it ran, whether by hand or on schedule, and with how many materials. */
function runLine(item: InboxItem): string {
  const materials = item.materials ? ` · ${item.materials} 篇资料` : '';
  return `${when(item.createdAt)} · ${item.manual ? '手动' : '定时'}${materials}`;
}

/** Every plan run across assistants, newest first; opening one goes to the reply in that chat and marks it read. */
export function InboxPanel({ items, bots, onOpen }: InboxPanelProps) {
  const unread = items.filter(item => item.unread).length;
  const name = (botId: string) => bots.find(bot => bot.botId === botId)?.name ?? '助手';
  return (
    <section className="task-panel results-panel inbox-panel">
      <h3>计划结果 <span>{unread ? `${unread} 条未读` : `${items.length} 条`}</span></h3>
      {items.length === 0 ? (
        <div className="task-empty">
          <span>◷</span>
          <p>还没有计划运行过。计划到点执行后，结果会出现在这里，也会发回对应的聊天。</p>
        </div>
      ) : (
        items.map(item => (
          <button
            key={item.taskId}
            className={item.unread ? 'result-entry inbox-entry unread' : 'result-entry inbox-entry'}
            onClick={() => onOpen(item)}
          >
            <strong>
              {item.unread && <span className="inbox-dot" aria-hidden="true" />}
              {item.unread && <span className="visually-hidden">未读，</span>}
              {name(item.botId)} · {item.routineName}
            </strong>
            <span className={item.status === 'failed' ? 'inbox-failed' : undefined}>
              {item.status === 'failed' ? '未完成，打开聊天查看原因' : item.unchanged ? `无变化，未提醒 · ${item.preview}` : item.preview}
            </span>
            <span>{runLine(item)}</span>
          </button>
        ))
      )}
    </section>
  );
}
