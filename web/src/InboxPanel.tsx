import type { InboxItem, UpcomingPlan } from '../../src/contracts/inbox';
import { shanghaiTime } from './shanghai-time';

type InboxPanelProps = {
  items: InboxItem[];
  upcoming: UpcomingPlan[];
  bots: { botId: string; name: string }[];
  onOpen: (item: InboxItem) => void;
};

// A run already due waits for the Mac to wake, the host to start, or today's budget; it is not scheduled in the past.
const DUE = '已到时间，等待运行';

/** When it ran, whether by hand or on schedule, and with how many materials. */
function runLine(item: InboxItem): string {
  const materials = item.materials ? ` · ${item.materials} 篇资料` : '';
  return `${shanghaiTime(item.createdAt)} · ${item.manual ? '手动' : '定时'}${materials}`;
}

/** Every plan run across assistants, newest first; opening one goes to the reply in that chat and marks it read. */
export function InboxPanel({ items, upcoming, bots, onOpen }: InboxPanelProps) {
  const unread = items.filter(item => item.unread).length;
  const name = (botId: string) => bots.find(bot => bot.botId === botId)?.name ?? '助手';
  return (
    <section className="task-panel results-panel inbox-panel">
      <h3>计划结果 <span>{unread ? `${unread} 条未读` : `${items.length} 条`}</span></h3>
      {upcoming.length > 0 && (
        <section className="inbox-upcoming" aria-label="接下来要运行的计划">
          <h4>接下来</h4>
          <ul>
            {upcoming.map(plan => (
              <li key={plan.routineId}>
                <span>{name(plan.botId)} · {plan.routineName}</span>
                <time dateTime={plan.at}>{Date.parse(plan.at) <= Date.now() ? DUE : shanghaiTime(plan.at)}</time>
              </li>
            ))}
          </ul>
        </section>
      )}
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
