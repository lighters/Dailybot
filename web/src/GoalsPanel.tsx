import { useRef, useState } from 'react';
import type { BotDefinition } from '../../src/contracts/domain';
import type { Goal, GoalAction, GoalStatus } from '../../src/contracts/goals';
import { Icon } from './icons';
import { shanghaiTime } from './shanghai-time';

type GoalsPanelProps = {
  goals: Goal[];
  bots: BotDefinition[];
  busy: boolean;
  /** Resolves when the change is saved; a refused one shows its reason here. */
  onAct: (goal: Goal, action: GoalAction) => Promise<void>;
  onOpenChat: (botId: string) => void;
};

const GROUPS: { title: string; statuses: GoalStatus[] }[] = [
  { title: '进行中', statuses: ['active'] },
  { title: '已暂停', statuses: ['paused'] },
  { title: '已完成或结束', statuses: ['done', 'ended'] },
];
const STATUS_LABELS: Record<GoalStatus, string> = { active: '进行中', paused: '已暂停', done: '已完成', ended: '已结束' };
// Completing or ending cannot be undone, so each takes a second click on the same button.
const ACTION_LABELS: Record<GoalAction, { label: string; confirm?: string }> = {
  pause: { label: '暂停' },
  resume: { label: '继续' },
  complete: { label: '标为完成', confirm: '确认完成（不能撤销）' },
  end: { label: '结束目标', confirm: '确认结束（不能撤销）' },
};
const ACTIONS_FOR: Record<GoalStatus, GoalAction[]> = {
  active: ['pause', 'complete', 'end'], paused: ['resume', 'complete', 'end'], done: [], ended: [],
};

/**
 * 目标 (R7-01 direction A, branch): what the user asked assistants to keep pushing, by state. A row opens the goal's
 * page with its terms and the user's own actions; the work itself happens in the assistant's chat.
 */
export function GoalsPanel({ goals, bots, busy, onAct, onOpenChat }: GoalsPanelProps) {
  const [openId, setOpenId] = useState<string>();
  const [arming, setArming] = useState<GoalAction>();
  const [error, setError] = useState('');
  // The action buttons change or go away after an action; the page's title keeps the keyboard's place.
  const title = useRef<HTMLElement>(null);
  const nameOf = (botId: string) => bots.find(bot => bot.botId === botId)?.name ?? '已删除的助手';
  const open = goals.find(goal => goal.goalId === openId);
  if (open) {
    const act = async (action: GoalAction) => {
      if (ACTION_LABELS[action].confirm && arming !== action) {
        setArming(action);
        return;
      }
      setError('');
      try {
        await onAct(open, action);
        setArming(undefined);
        title.current?.focus();
      } catch (e) {
        setError((e as Error).message);
      }
    };
    return (
      <>
        <div className="panel-subhead">
          <button className="panel-round" aria-label="返回目标" onClick={() => { setOpenId(undefined); setArming(undefined); }}>
            <Icon name="back"/>
          </button>
          <strong className="panel-top-title" ref={title} tabIndex={-1}>{open.title}</strong>
        </div>
        <section className="panel-group goal-page">
          <div className="panel-card">
            {([
              ['状态', STATUS_LABELS[open.status]], ['完成条件', open.doneWhen], ['每次交付', open.deliverable], ['下一步', open.nextStep],
            ] as const).map(([label, value]) => (
              <div className="panel-row" key={label}>
                <span className="panel-row-main">
                  <small>{label}</small>
                  {/* The state is what an action changes; a screen reader hears the new one. */}
                  <span aria-live={label === '状态' ? 'polite' : undefined}>{value}</span>
                </span>
              </div>
            ))}
            <div className="panel-row">
              <span className="panel-row-main"><small>负责</small><span>{nameOf(open.botId)}</span></span>
              <button className="settings-button" onClick={() => onOpenChat(open.botId)}>到「{nameOf(open.botId)}」的聊天</button>
            </div>
          </div>
          <p className="details-caption">创建于 {shanghaiTime(open.createdAt)} · 第 {open.revision} 版。目标不会自己定时运行，需要定时就在聊天里让助手建计划。</p>
          <div className="goal-actions">
            {ACTIONS_FOR[open.status].map(action => (
              <button
                key={action}
                className={action === 'end' ? 'settings-button danger' : 'settings-button'}
                disabled={busy}
                onClick={() => void act(action)}
              >
                {arming === action ? ACTION_LABELS[action].confirm : ACTION_LABELS[action].label}
              </button>
            ))}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      </>
    );
  }
  return (
    <section className="task-panel pending-panel" aria-label="目标列表">
      <p className="pending-intro">你交代要持续推进的事。点一项看完成条件和下一步；暂停、完成或结束也在那里。</p>
      {goals.length === 0 && <p className="results-empty">还没有目标。在聊天里说“帮我持续跟进……”，确认目标提议后会出现在这里。</p>}
      {GROUPS.map(group => {
        const rows = goals.filter(goal => group.statuses.includes(goal.status));
        if (!rows.length) return null;
        return (
          <div key={group.title} className="pending-group">
            <h3>{group.title}</h3>
            {rows.map(goal => (
              <article key={goal.goalId} className="result-entry">
                <button className="result-open" onClick={() => setOpenId(goal.goalId)}>
                  <strong>{goal.title}</strong>
                  <span>{nameOf(goal.botId)} · 下一步：{goal.nextStep} · {shanghaiTime(goal.updatedAt)}</span>
                </button>
              </article>
            ))}
          </div>
        );
      })}
    </section>
  );
}
