import { useEffect, useState } from 'react';
import type { SharedMemory } from '../../src/contracts/domain';
import { MEMORY_MAX_CHARACTERS, SHARED_MEMORY_MAX_ENTRIES } from '../../src/contracts/memory';
import { api } from './api';
import { WhenField } from './MemorySection';
import { newRequestId } from './request-id';
import { shanghaiTime } from './shanghai-time';

// The web is on by default, so the note says these facts go with every assistant that reads pages or searches.
const INTRO =
  '所有助手都会用到，如称呼、城市、写作偏好；某个助手专用的在它的详情 → 记忆。' +
  '开着联网的助手读网页、搜索时也带着它们，不要写密码、证件号。';

type Draft = { content: string; when: string };

function MemoryForm({ initial, busy, saveLabel, onSave, onCancel }: {
  initial: Draft;
  busy: boolean;
  saveLabel: string;
  onSave: (draft: Draft) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <form
      className="connector-form skill-form"
      onSubmit={e => {
        e.preventDefault();
        if (draft.content.trim()) onSave(draft);
      }}
    >
      <label>
        记住什么
        <textarea
          value={draft.content}
          maxLength={MEMORY_MAX_CHARACTERS}
          required
          rows={3}
          disabled={busy}
          onChange={e => setDraft({ ...draft, content: e.target.value })}
        />
      </label>
      <WhenField value={draft.when} disabled={busy} onChange={when => setDraft({ ...draft, when })} />
      <div className="connector-form-actions">
        <button type="button" className="settings-button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" className="settings-button primary" disabled={busy || !draft.content.trim()}>{saveLabel}</button>
      </div>
    </form>
  );
}

/** Settings → 记忆: the memories every assistant uses (R4-01); only the user adds, edits and deletes them. */
export function MemorySettings() {
  const [memories, setMemories] = useState<SharedMemory[]>();
  // 'new', or the id and revision the editor opened on, so an edit saved elsewhere meanwhile is a conflict.
  const [editing, setEditing] = useState<'new' | { id: string; revision: number }>();
  // Every assistant loses a deleted memory, so deleting takes a second click.
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => setMemories((await api<{ memories: SharedMemory[] }>('/api/memories')).memories);
  useEffect(() => {
    load().catch(e => setError((e as Error).message));
  }, []);
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await run();
      setEditing(undefined);
      setDeleting(undefined);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-group settings-memory">
      <h3>所有助手共用</h3>
      <p className="settings-note">{INTRO}</p>
      <div className="settings-card">
        {!memories && <p className="settings-note">正在读取…</p>}
        {memories?.length === 0 && editing !== 'new' && <p className="settings-note">还没有共用的记忆。</p>}
        {memories?.map(memory => (
          <div className="settings-row connector-row" key={memory.id}>
            {typeof editing === 'object' && editing.id === memory.id ? (
              <MemoryForm
                initial={{ content: memory.content, when: memory.when ?? '' }}
                busy={busy}
                saveLabel={`保存 · 第 ${editing.revision + 1} 版`}
                onCancel={() => setEditing(undefined)}
                onSave={draft => void act(() => api(
                  `/api/memories/${memory.id}`, { expectedRevision: editing.revision, ...draft }, 'PATCH',
                ))}
              />
            ) : (
              <>
                <div className="settings-row-text">
                  <strong>{memory.content}</strong>
                  <small>
                    {memory.when ? `适用：${memory.when} · ` : ''}第 {memory.revision} 版 · {shanghaiTime(memory.updatedAt)}
                  </small>
                </div>
                <div className="settings-row-control">
                  <button
                    className="settings-button"
                    disabled={busy}
                    onClick={() => {
                      setEditing({ id: memory.id, revision: memory.revision });
                      setDeleting(undefined);
                    }}
                  >
                    编辑
                  </button>
                  {deleting === memory.id ? (
                    <button
                      className="settings-button danger"
                      disabled={busy}
                      onClick={() => void act(() => api(`/api/memories/${memory.id}`, undefined, 'DELETE'))}
                    >
                      确认删除（所有助手）
                    </button>
                  ) : (
                    <button
                      className="settings-button"
                      disabled={busy}
                      aria-label={`删除记忆：${memory.content}`}
                      onClick={() => setDeleting(memory.id)}
                    >
                      删除
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        ))}
        {editing === 'new' && (
          <div className="settings-row connector-row">
            <MemoryForm
              initial={{ content: '', when: '' }}
              busy={busy}
              saveLabel="保存记忆"
              onCancel={() => setEditing(undefined)}
              onSave={draft => void act(() => api('/api/memories', { ...draft, requestId: newRequestId() }))}
            />
          </div>
        )}
      </div>
      {editing !== 'new' && (memories?.length ?? 0) < SHARED_MEMORY_MAX_ENTRIES && (
        <div className="skill-add-actions">
          <button className="settings-button" disabled={busy || !memories} onClick={() => setEditing('new')}>添加记忆</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
