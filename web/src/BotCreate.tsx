import { useRef, useState } from 'react';
import { api } from './api';
import { loadCreation, saveCreation, clearCreation, editCreation } from './create-intent';
import type { BotDefinition } from '../../src/contracts/domain';
import { useInertOutside } from './modal';

export function BotCreate({ onCreated, onClose }: { onCreated: (bot: BotDefinition) => void; onClose: () => void }) {
  const modal = useRef<HTMLElement>(null);
  useInertOutside(modal);
  const [intent, setIntent] = useState(() => loadCreation(localStorage));
  const { name, purpose } = intent;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  function edit(field: 'name' | 'purpose', value: string) {
    setIntent(current => {
      const next = editCreation(current, field, value);
      saveCreation(localStorage, next);
      return next;
    });
  }
  function template(name: string, purpose: string) {
    const next = editCreation(editCreation(intent, 'name', name), 'purpose', purpose);
    saveCreation(localStorage, next);
    setIntent(next);
  }
  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const pending = { ...intent, submitted: true };
    saveCreation(localStorage, pending);
    setIntent(pending);
    setBusy(true);
    setError('');
    try {
      const result = await api<{ bot: BotDefinition }>('/api/bots', { name, purpose, requestId: intent.requestId });
      clearCreation(localStorage);
      onCreated(result.bot);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="modal-backdrop"
      onClick={e => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={modal}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-title"
        onKeyDown={e => {
          // Stopped here so the app's own Escape (closing the panel behind) does not fire as well.
          if (e.key === 'Escape') e.stopPropagation();
          if (e.key === 'Escape' && !busy) onClose();
        }}
      >
        <button className="close" aria-label="关闭创建窗口" onClick={onClose} disabled={busy}>
          ×
        </button>
        <div className="modal-symbol">＋</div>
        <h2 id="create-title">认识你的新伙伴</h2>
        <p className="muted">给它一个名字，或者告诉它负责什么。其余的边聊边完善。</p>
        <form onSubmit={create}>
          <label>
            名字
            <input
              autoFocus
              placeholder="比如：小会、项目管家"
              maxLength={60}
              value={name}
              onChange={e => edit('name', e.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            它负责什么
            <textarea
              placeholder="比如：帮我准备会议，整理纪要和行动项"
              maxLength={2000}
              value={purpose}
              onChange={e => edit('purpose', e.target.value)}
              disabled={busy}
            />
          </label>
          <div className="template-row">
            <span>也可以从这里开始</span>
            <button type="button" disabled={busy} onClick={() => template('会议助手', '帮助准备会议、整理纪要和行动项')}>
              会议助手
            </button>
            <button type="button" disabled={busy} onClick={() => template('研究助手', '整理项目资料、提取来源与待核问题')}>
              研究助手
            </button>
          </div>
          {intent.submitted && !busy && <p className="small muted">上次创建尚未确认，重试会查回同一个 Bot。</p>}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <button className="primary wide" disabled={busy || (!name.trim() && !purpose.trim())}>
            {busy ? '正在创建…' : '创建并开始聊天'}
          </button>
          <p className="small muted center">创建时不调用模型，也不需要连接账号。</p>
        </form>
      </section>
    </div>
  );
}
