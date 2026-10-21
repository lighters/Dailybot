import { useState } from 'react';
import type { BotDefinition, DelegationReceipt, TaskRecord } from '../../src/contracts/domain';
import { Icon } from './icons';
import { avatarColor } from './avatar-color';
import { MessageContent } from './MessageContent';
import { TaskArtifactLink } from './TaskArtifacts';

export function eligibleDelegationBots(main: BotDefinition, bots: BotDefinition[]): BotDefinition[] {
  return main.isMain
    ? bots.filter(bot => bot.botId !== main.botId && !bot.isMain && bot.ownerId === main.ownerId && bot.status === 'active')
    : [];
}

export function delegationMessage(botName: string, objective: string): string {
  return `让「${botName}」负责：${objective.trim()}`;
}

export function delegationProgress(parent: TaskRecord, child?: TaskRecord): string {
  if (!child)
    return parent.status === 'cancelled'
      ? '协作已取消'
      : parent.status === 'failed'
        ? '协作未完成，请查看工作记录'
        : '任务已交接，正在同步进展';
  if (child.status === 'cancelled') return '专业 Bot 任务已取消';
  if (child.status === 'failed') return '专业 Bot 未完成任务，可打开独立聊天查看';
  if (child.status === 'succeeded')
    return parent.status === 'succeeded'
      ? '专业 Bot 已完成 · 主助手已汇总'
      : parent.status === 'failed' || parent.status === 'cancelled'
        ? '专业 Bot 成果已保存'
        : '专业 Bot 已完成 · 主助手正在汇总';
  if (/等待恢复/.test(child.phase)) return '等待恢复协作';
  return child.status === 'queued' ? '专业 Bot 等待执行' : child.recoveredAt ? '专业 Bot 正在恢复执行' : '专业 Bot 正在处理';
}

type DelegationCardProps = {
  task: TaskRecord;
  receipt: DelegationReceipt;
  child?: TaskRecord;
  color?: string;
  onOpenBot: (id: string) => void;
};

export function DelegationCard({ task, receipt, child, color, onOpenBot }: DelegationCardProps) {
  return (
    <section className="delegation-card" aria-label={`交给 ${receipt.botName} 的协作任务`}>
      <p className="delegation-marker">
        已交给
        <button
          className="delegation-open"
          aria-label={`打开 ${receipt.botName} 的独立聊天`}
          onClick={() => onOpenBot(receipt.botId)}
        >
          <span className="delegation-dot" style={{ background: color && avatarColor(color) }} aria-hidden="true"/>
          {receipt.botName}
        </button>
        <span role="status">· {delegationProgress(task, child)}</span>
      </p>
      {child?.status === 'succeeded' && child.response && (
        <details className="delegation-result">
          <summary>查看 {receipt.botName} 的成果</summary>
          <MessageContent content={child.response} />
          <TaskArtifactLink task={child} />
        </details>
      )}
    </section>
  );
}

export function DelegationPicker({
  bots,
  draft,
  busy,
  onSend,
  onClose,
}: {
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
      className="delegation-picker"
      aria-label="交给专业 Bot"
      onSubmit={e => {
        e.preventDefault();
        if (selected && objective.trim() && message.length <= 8000)
          void onSend(message).then(sent => {
            if (sent) onClose();
          });
      }}
    >
      <div className="delegation-picker-heading">
        <strong>交给专业 Bot</strong>
        <button type="button" aria-label="关闭协作选择" onClick={onClose} disabled={busy}>
          <Icon name="close" />
        </button>
      </div>
      {bots.length ? (
        <>
          <label>
            负责的 Bot
            <select value={botId} disabled={busy} onChange={e => setBotId(e.target.value)}>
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
              maxLength={Math.max(1, 8000 - delegationMessage(selected?.name ?? '', '').length)}
              required
              disabled={busy}
              placeholder="交代目标、范围和希望拿到的成果"
              onChange={e => setObjective(e.target.value)}
            />
          </label>
          <p className="delegation-sharing">主助手只分享本轮资料快照，不发送整段聊天；结果会回到这里。</p>
          {message.length > 8000 && (
            <p className="error" role="alert">
              任务目标过长，请缩短后发送。
            </p>
          )}
          <button className="delegation-submit" disabled={busy || !selected || !objective.trim() || message.length > 8000}>
            {busy ? '正在交接…' : '交给 Bot'}
          </button>
        </>
      ) : (
        <p className="delegation-empty">先创建一位专业 Bot，再把任务交给它。</p>
      )}
    </form>
  );
}
