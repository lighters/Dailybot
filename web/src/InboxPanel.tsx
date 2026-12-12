import type { InboxItem, UpcomingPlan } from '../../src/contracts/inbox';
import { shanghaiTime } from './shanghai-time';

type InboxPanelProps = {
  readState?: {
    status: 'loading' | 'ready' | 'unavailable';
    hasSnapshot: boolean;
    error?: string;
  };
  items: InboxItem[];
  upcoming: UpcomingPlan[];
  bots: { botId: string; name: string }[];
  onOpen: (item: InboxItem) => void;
};

// A run already due waits for the Mac to wake, the host to start, or today's budget; it is not scheduled in the past.
const DUE = '已到时间，等待运行';
const READING = '正在读取计划结果…';
const UNAVAILABLE = '暂时无法读取计划结果。';
const STALE = '当前展示上次计划结果和接下来安排，可能未更新。';

/** When it ran, whether by hand or on schedule, and with how many materials. */
function runLine(item: InboxItem): string {
  const materials = item.materials ? ` · ${item.materials} 篇资料` : '';
  return `${shanghaiTime(item.createdAt)} · ${item.manual ? '手动' : '定时'}${materials}`;
}

/** Every plan run across assistants, newest first; opening one goes to the reply in that chat and marks it read. */
export function InboxPanel({
  items, upcoming, bots, onOpen, readState = { status: 'ready', hasSnapshot: true },
}: InboxPanelProps) {
  const unread = items.filter(item => item.unread).length;
  const name = (botId: string) => bots.find(bot => bot.botId === botId)?.name ?? '助手';
  const { status, hasSnapshot } = readState;
  return (
    <section className="task-panel results-panel inbox-panel">
      <h3>计划结果 <span>{hasSnapshot ? unread ? `${unread} 条未读` : `${items.length} 条` : '—'}</span></h3>
      {status === 'loading' && <p className="details-caption" role="status">{READING}</p>}
      {status === 'unavailable' && (
        <p className="details-error" role="alert">{UNAVAILABLE}{readState.error}</p>
      )}
      {hasSnapshot && status !== 'ready' && (
        <p className="details-caption">{STALE}</p>
      )}
      {hasSnapshot && upcoming.length > 0 && (
        <section className="inbox-upcoming" aria-label="接下来的计划">
          <h4>接下来</h4>
          <ul>
            {upcoming.map(plan => (
              <li key={plan.routineId}>
                <span>{plan.issueWatch && `核对 #${plan.issueWatch.number} · `}{name(plan.botId)} · {plan.routineName}</span>
                <time dateTime={plan.at}>
                  {Date.parse(plan.at) <= Date.now() ? plan.issueWatch ? '已到时间，等待核对' : DUE : shanghaiTime(plan.at)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      )}
      {hasSnapshot && items.length === 0 && status === 'ready' ? (
        <p className="inbox-empty">还没有计划运行过，结果会在这里显示。</p>
      ) : (
        hasSnapshot && items.map(item => (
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
