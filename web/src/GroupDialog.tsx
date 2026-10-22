import { useRef, useState } from 'react';
import type { BotDefinition } from '../../src/contracts/domain';
import { GROUP_MEMBER_MAX, GROUP_NAME_MAX, type GroupChat } from '../../src/contracts/group-chat';
import { api } from './api';
import { Avatar } from './ChatMessages';
import { useModal } from './modal';
import { newRequestId } from './request-id';

type GroupDialogProps = {
  bots: BotDefinition[];
  /** Renames this group; without it the dialog creates one. */
  group?: GroupChat;
  onDone: (group: GroupChat) => void;
  onClose: () => void;
};

/** 新建群聊 picks 1–3 specialists (the main assistant hosts every group); 编辑群聊 renames it. */
export function GroupDialog({ bots, group, onDone, onClose }: GroupDialogProps) {
  const modal = useModal();
  const [name, setName] = useState(group?.name ?? '');
  const [members, setMembers] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // One id per dialog: a retried create finds the group the first attempt made.
  const requestId = useRef(newRequestId());
  const specialists = bots.filter(bot => !bot.isMain && bot.status === 'active');
  const placeholder = specialists.filter(bot => members.includes(bot.botId)).map(bot => bot.name).join('、') || '默认用成员名';
  const title = group ? '编辑群聊' : '新建群聊';
  function toggle(botId: string) {
    setMembers(current => current.includes(botId) ? current.filter(id => id !== botId) : [...current, botId]);
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = group
        ? await api<GroupChat>(`/api/groups/${group.groupId}`, { expectedRevision: group.revision, name: name.trim() }, 'PATCH')
        : await api<GroupChat>('/api/groups', {
          requestId: requestId.current, memberBotIds: members, ...(name.trim() ? { name: name.trim() } : {}),
        });
      onDone(saved);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const invalid = group ? !name.trim() : members.length < 1 || members.length > GROUP_MEMBER_MAX;
  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section
        ref={modal}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-dialog-title"
        onKeyDown={e => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          if (!busy) onClose();
        }}
      >
        <button className="close" aria-label={`关闭${title}窗口`} onClick={onClose} disabled={busy}>×</button>
        <h2 id="group-dialog-title">{title}</h2>
        {!group && <p className="muted">选 1–{GROUP_MEMBER_MAX} 位专业助手，主助手会自动加入并主持。</p>}
        <form onSubmit={submit}>
          {!group && (
            <fieldset className="group-pick">
              <legend>成员</legend>
              {specialists.length === 0 && <p className="small muted">还没有专业助手。先新建一位助手，再建群。</p>}
              {specialists.map(bot => {
                const checked = members.includes(bot.botId);
                return (
                  <label key={bot.botId} className="group-pick-row">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy || (!checked && members.length >= GROUP_MEMBER_MAX)}
                      onChange={() => toggle(bot.botId)}
                    />
                    <Avatar bot={bot}/>
                    <span className="menu-text"><strong>{bot.name}</strong><small>{bot.purpose}</small></span>
                  </label>
                );
              })}
            </fieldset>
          )}
          <label>
            群名
            <input
              autoFocus={Boolean(group)}
              placeholder={group ? '' : placeholder}
              maxLength={GROUP_NAME_MAX}
              value={name}
              onChange={e => setName(e.target.value)}
              disabled={busy}
            />
          </label>
          {error && <p role="alert" className="error">{error}</p>}
          <button className="primary wide" disabled={busy || invalid}>
            {busy ? '正在保存…' : group ? '保存' : '创建群聊'}
          </button>
          {!group && <p className="small muted center">建群不调用模型；在群里 @ 的每位助手各用至少 1 次模型请求。</p>}
        </form>
      </section>
    </div>
  );
}
