import { useState, type Ref } from 'react';
import { MESSAGE_MAX, taskDelegations, type BotDefinition, type DelegationReceipt, type TaskRecord } from '../../src/contracts/domain';
import { Icon } from './icons';
import { avatarColor } from './avatar-color';
import { MessageContent } from './MessageContent';
import { TaskArtifactLink } from './TaskArtifacts';
import { recoveryStatusText } from './task-outcome';

export function eligibleDelegationBots(main: BotDefinition, bots: BotDefinition[]): BotDefinition[] {
  return main.isMain
    ? bots.filter(bot => bot.botId !== main.botId && !bot.isMain && bot.ownerId === main.ownerId && bot.status === 'active')
    : [];
}

export function delegationMessage(botName: string, objective: string): string {
  return `让「${botName}」负责：${objective.trim()}`;
}

/** One card per assistant: its own state; only the last card mentions the main assistant's summary. */
export function delegationProgress(parent: TaskRecord, child?: TaskRecord, last = true): string {
  if (!child)
    return parent.status === 'cancelled'
      ? '已取消'
      : parent.status === 'failed'
        ? '没有完成'
        : '已交出，正在同步进展';
  if (child.status === 'cancelled') return '已取消';
  if (child.status === 'failed') return '没有完成，可打开它的聊天查看';
  if (child.status === 'succeeded') {
    if (parent.status === 'failed' || parent.status === 'cancelled') return '已完成，成果已保存';
    const parentRecovery = last ? recoveryStatusText(parent) : undefined;
    if (parentRecovery) return `已完成 · ${parentRecovery}`;
    return parent.status !== 'succeeded' && last ? '已完成 · 主助手正在汇总' : '已完成';
  }
  const recovery = recoveryStatusText(child);
  if (recovery) return recovery;
  if (/等待恢复/.test(child.phase)) return '等待恢复';
  return child.status === 'queued' ? '等待开始' : child.recoveredAt ? '正在恢复' : '正在处理';
}

type DelegationCardProps = {
  task: TaskRecord;
  receipt: DelegationReceipt;
  /** The last card under the message; earlier ones leave the summary to it. */
  last?: boolean;
  child?: TaskRecord;
  color?: string;
  onOpenBot: (id: string) => void;
};

export function DelegationCard({ task, receipt, last, child, color, onOpenBot }: DelegationCardProps) {
  return (
    <section className="delegation-card" aria-label={`交给 ${receipt.botName} 的协作任务`}>
      <p className="delegation-marker">
        已交给
        <button
          className="delegation-open"
          aria-label={`打开「${receipt.botName}」的独立聊天`}
          onClick={() => onOpenBot(receipt.botId)}
        >
          <span className="delegation-dot" style={{ background: color && avatarColor(color) }} aria-hidden="true"/>
          {receipt.botName}
        </button>
        <span role="status">
          <span className="visually-hidden">{receipt.botName}</span>
          <span aria-hidden="true">· </span>
          {delegationProgress(task, child, last)}
        </span>
      </p>
      {child?.status === 'succeeded' && child.response && (
        <details className="delegation-result">
          <summary>查看「{receipt.botName}」的成果</summary>
          <MessageContent content={child.response} />
          <TaskArtifactLink task={child} />
        </details>
      )}
    </section>
  );
}

const active = (status: TaskRecord['status']) => status === 'queued' || status === 'running';

/** The assistants the request named that have not started: waiting their turn, or never started when it failed. */
export function DelegationQueue({ task, delegated }: { task: TaskRecord; delegated: TaskRecord[] }) {
  const started = new Set(taskDelegations(task).map(receipt => receipt.botId));
  const waiting = (task.plannedDelegations ?? []).filter(planned => !started.has(planned.botId));
  if (!waiting.length) return null;
  const names = waiting.map(planned => planned.botName).join('、');
  // A request that succeeded with fewer handoffs was the model's choice, and its reply says so.
  if (task.status === 'succeeded') return null;
  if (!active(task.status)) return <p className="delegation-queue">没有开始：{names}</p>;
  // A running request whose next handoff was refused, or that the model chose to stop, is waiting on nobody.
  const working = delegated.some(child => child.parentTaskId === task.taskId && active(child.status));
  return working ? <p className="delegation-queue">接下来：{names} · 等前面的助手完成</p> : null;
}

export function DelegationPicker({
  ref,
  bots,
  draft,
  busy,
  onSend,
  onClose,
}: {
  ref?: Ref<HTMLFormElement>;
  bots: BotDefinition[];
  draft: string;
  busy: boolean;
  onSend: (content: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [botId, setBotId] = useState(bots[0]?.botId ?? '');
  const [objective, setObjective] = useState(draft);
  const selected = bots.find(bot => bot.botId === botId);
  const message = selected ? delegationMessage(selected.name, objective) : '';
  const sameName =
    selected &&
    bots.filter(bot => bot.name.normalize('NFKC').trim().toLocaleLowerCase() === selected.name.normalize('NFKC').trim().toLocaleLowerCase())
      .length > 1;
  return (
    <form
      ref={ref}
      className="delegation-picker"
      aria-label="交给助手"
      onSubmit={e => {
        e.preventDefault();
        if (selected && objective.trim() && message.length <= MESSAGE_MAX)
          void onSend(message).then(sent => {
            if (sent) onClose();
          });
      }}
    >
      <div className="delegation-picker-heading">
        <strong>交给助手</strong>
        {/* With no specialist yet there is no field, so the keyboard starts here. */}
        <button type="button" aria-label="关闭协作选择" autoFocus={!bots.length} onClick={onClose} disabled={busy}>
          <Icon name="close" />
        </button>
      </div>
      {bots.length ? (
        <>
          <label>
            负责的助手
            {/* Opened from the + menu: the keyboard starts here rather than back on the + button. */}
            <select autoFocus value={botId} disabled={busy} onChange={e => setBotId(e.target.value)}>
              {bots.map(bot => (
                <option key={bot.botId} value={bot.botId}>
                  {bot.name}
                </option>
              ))}
            </select>
          </label>
          {selected && <p className="delegation-purpose">{selected.purpose}</p>}
          {sameName && (
            <p className="delegation-sharing" role="note">
              存在同名 Bot，请先在助手设置中改成唯一名称，避免交接歧义。
            </p>
          )}
          <label>
            任务目标
            <textarea
              value={objective}
              maxLength={Math.max(1, MESSAGE_MAX - delegationMessage(selected?.name ?? '', '').length)}
              required
              disabled={busy}
              placeholder="交代目标、范围和希望拿到的成果"
              onChange={e => setObjective(e.target.value)}
            />
          </label>
          <p className="delegation-sharing">主助手只分享本轮资料快照，不发送整段聊天；结果会回到这里。</p>
          {message.length > MESSAGE_MAX && (
            <p className="error" role="alert">
              任务目标过长，请缩短后发送。
            </p>
          )}
          <button className="delegation-submit" disabled={busy || !selected || !objective.trim() || message.length > MESSAGE_MAX}>
            {busy ? '正在交接…' : '交给助手'}
          </button>
        </>
      ) : (
        <p className="delegation-empty">先创建一位专业助手，再把任务交给它。</p>
      )}
    </form>
  );
}
