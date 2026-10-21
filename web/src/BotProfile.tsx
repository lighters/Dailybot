import { newRequestId } from './request-id';
import { useRef, useState } from 'react';
import { api } from './api';
import type { BotDefinition } from '../../src/contracts/domain';
import { useInertOutside } from './modal';
export function BotProfile({
  bot,
  onUpdated,
  onClose,
}: {
  bot: BotDefinition;
  onUpdated: (bot: BotDefinition) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(bot.name);
  const [purpose, setPurpose] = useState(bot.purpose);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const copyId = useRef(newRequestId());
  const modal = useRef<HTMLElement>(null);
  useInertOutside(modal);
  async function mutate(action: string) {
    setBusy(true);
    setError('');
    try {
      if (action === 'save')
        onUpdated(
          await api<BotDefinition>(
            `/api/bots/${bot.botId}`,
            { expectedProfileVersion: bot.profileVersion, patch: { name, purpose } },
            'PATCH',
          ),
        );
      else if (action === 'duplicate')
        onUpdated((await api<{ bot: BotDefinition }>(`/api/bots/${bot.botId}/duplicate`, { requestId: copyId.current })).bot);
      else if (action === 'hide' || action === 'pin')
        onUpdated(
          await api<BotDefinition>(
            `/api/bots/${bot.botId}`,
            { expectedProfileVersion: bot.profileVersion, patch: action === 'hide' ? { hidden: !bot.hidden } : { pinned: !bot.pinned } },
            'PATCH',
          ),
        );
      else onUpdated(await api<BotDefinition>(`/api/bots/${bot.botId}/${action}`, {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop">
      <section
        ref={modal}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-title"
        onKeyDown={e => {
          // Stopped here so the app's own Escape (closing the panel behind) does not fire as well.
          if (e.key === 'Escape') e.stopPropagation();
          if (e.key === 'Escape' && !busy) onClose();
        }}
      >
        <button className="close" aria-label="关闭设置" onClick={onClose} disabled={busy}>
          ×
        </button>
        <h2 id="profile-title">{bot.name} 的工作方式</h2>
        <form
          onSubmit={e => {
            e.preventDefault();
            void mutate('save');
          }}
        >
          <label>
            名字
            <input
              autoFocus
              value={name}
              maxLength={60}
              onChange={e => setName(e.target.value)}
              disabled={busy || bot.status !== 'active'}
            />
          </label>
          <label>
            职责
            <textarea
              value={purpose}
              maxLength={2000}
              onChange={e => setPurpose(e.target.value)}
              disabled={busy || bot.status !== 'active'}
            />
          </label>
          <p className="small muted">新任务使用更新后的职责。已经开始的任务保留原版本。</p>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <button className="primary wide" disabled={busy || bot.status !== 'active'}>
            保存修改
          </button>
        </form>
        <div className="profile-actions">
          <button disabled={busy} onClick={() => void mutate('duplicate')}>
            复制 Bot
          </button>
          {bot.status === 'active' && (
            <>
              <button disabled={busy} onClick={() => void mutate('pin')}>
                {bot.pinned ? '取消置顶' : '置顶'}
              </button>
              <button disabled={busy} onClick={() => void mutate('hide')}>
                {bot.hidden ? '显示 Bot' : '隐藏 Bot'}
              </button>
            </>
          )}
          {!bot.isMain && (
            <button
              disabled={busy || bot.status === 'archiving'}
              onClick={() => void mutate(bot.status === 'archived' ? 'restore' : 'archive')}
            >
              {bot.status === 'archived' ? '恢复 Bot' : '归档 Bot'}
            </button>
          )}
        </div>
        <p className="small muted">隐藏仅调整列表；归档会停止接收新任务并取消当前执行。聊天记录保留。</p>
      </section>
    </div>
  );
}
