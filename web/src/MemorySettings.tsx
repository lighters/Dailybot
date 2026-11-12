import { useEffect, useRef, useState } from 'react';
import type { SharedMemory } from '../../src/contracts/domain';
import { MEMORY_MAX_CHARACTERS, SHARED_MEMORY_MAX_ENTRIES, memoryImportLines } from '../../src/contracts/memory';
import { api } from './api';
import { WhenField } from './MemorySection';
import { intentRequestId, newRequestId, type RequestIntent } from './request-id';
import { shanghaiTime } from './shanghai-time';
import { copyText, type CopyState } from './TaskArtifacts';

// The web is on by default, so the note says these facts go with every assistant that reads pages or searches.
const INTRO =
  '所有助手都会用到，如称呼、城市、写作偏好；某个助手专用的在它的详情 → 记忆。' +
  '开着联网的助手读网页、搜索时也带着它们，不要写密码、证件号。';

type Draft = { content: string; when: string };

// What to ask another AI for: one fact per line, and nothing that should not be shared.
const EXPORT_PROMPT =
  '请列出你记得的关于我的信息，例如称呼、工作、所在城市和偏好。每行一条，用一句话写清楚；不要写密码、密钥、卡号或证件号。';
const COPY_LABELS: Record<CopyState, string> = { idle: '复制这段话', copied: '已复制', failed: '复制失败，请手动选中复制' };

/** Why some pasted lines are not offered, in one sentence; empty when every line is. */
function droppedNote({ secrets, duplicates, tooLong }: ReturnType<typeof memoryImportLines>['dropped']): string {
  const parts = [
    secrets ? `${secrets} 条像密码、密钥、卡号或证件号，已去掉` : '',
    duplicates ? `${duplicates} 条重复或已经记住` : '',
    tooLong ? `${tooLong} 条超过 ${MEMORY_MAX_CHARACTERS} 字` : '',
  ].filter(Boolean);
  return parts.length ? `${parts.join('；')}。` : '';
}

/** Paste what another AI remembers; each line the user keeps checked becomes one shared memory. */
function MemoryImport({ existing, uncertain, room, busy, onAdd, onCancel }: {
  existing: string[];
  uncertain: ReadonlySet<string>;
  room: number;
  busy: boolean;
  /** Resolves to the lines that were saved; on a failure partway the rest stay listed to try again. */
  onAdd: (lines: string[]) => Promise<string[]>;
  onCancel: () => void;
}) {
  const [copy, setCopy] = useState<CopyState>('idle');
  const [pasted, setPasted] = useState('');
  const [parsed, setParsed] = useState<ReturnType<typeof memoryImportLines>>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const reviewNote = useRef<HTMLParagraphElement>(null);
  // The paste form is gone when the list appears; the list's note takes the focus.
  useEffect(() => {
    if (parsed) reviewNote.current?.focus();
  }, [parsed]);
  if (!parsed) {
    return (
      <form
        className="connector-form skill-form"
        onSubmit={e => {
          e.preventDefault();
          const result = memoryImportLines(pasted, existing);
          setParsed(result);
          setChosen(new Set(result.items.slice(0, room)));
        }}
      >
        <p className="settings-note">把这段话发给另一个 AI，再把它的回答粘贴到下面：</p>
        <p className="memory-import-prompt">{EXPORT_PROMPT}</p>
        <div className="connector-form-actions">
          <button type="button" className="settings-button" onClick={() => void copyText(navigator.clipboard, EXPORT_PROMPT).then(setCopy)}>
            {COPY_LABELS[copy]}
          </button>
        </div>
        <label>
          粘贴回答
          <textarea value={pasted} rows={6} disabled={busy} onChange={e => setPasted(e.target.value)} />
        </label>
        <div className="connector-form-actions">
          <button type="button" className="settings-button" disabled={busy} onClick={onCancel}>取消</button>
          <button type="submit" className="settings-button primary" disabled={busy || !pasted.trim()}>整理</button>
        </div>
      </form>
    );
  }
  const picked = parsed.items.filter(line => chosen.has(line));
  // A lost receipt can already occupy the last slot; replaying its identity needs no new capacity.
  const requiredSlots = picked.filter(line => !uncertain.has(line) || !existing.includes(line)).length;
  const note = droppedNote(parsed.dropped);
  return (
    <form
      className="connector-form skill-form"
      onSubmit={e => {
        e.preventDefault();
        if (!picked.length || requiredSlots > room) return;
        void onAdd(picked).then(saved => {
          const done = new Set(saved);
          setParsed({ ...parsed, items: parsed.items.filter(line => !done.has(line)) });
          setChosen(new Set(picked.filter(line => !done.has(line))));
        });
      }}
    >
      <p className="settings-note" ref={reviewNote} tabIndex={-1}>
        {parsed.items.length ? `勾选要记住的，最多还能添加 ${room} 条。` : '没有可以添加的内容。'}{note}
      </p>
      {parsed.items.map(line => (
        <label className="check-row" key={line}>
          <input
            type="checkbox"
            checked={chosen.has(line)}
            disabled={busy}
            onChange={e => {
              const next = new Set(chosen);
              if (e.target.checked) next.add(line);
              else next.delete(line);
              setChosen(next);
            }}
          />
          {line}
        </label>
      ))}
      <div className="connector-form-actions">
        <button type="button" className="settings-button" disabled={busy} onClick={() => setParsed(undefined)}>返回修改</button>
        <button type="submit" className="settings-button primary" disabled={busy || !picked.length || requiredSlots > room}>
          添加选中的 {picked.length} 条
        </button>
      </div>
    </form>
  );
}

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
  // 'new', 'import', or the id and revision the editor opened on, so an edit saved elsewhere meanwhile is a conflict.
  const [editing, setEditing] = useState<'new' | 'import' | { id: string; revision: number }>();
  // Every assistant loses a deleted memory, so deleting takes a second click.
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const addIntent = useRef<RequestIntent>(undefined);
  const importIntents = useRef(new Map<string, string>());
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
  // One request per line, in order. A failure stops there and says which line; the saved ones show in the list and
  // leave the import, so trying again cannot save them twice.
  const importLines = async (lines: string[]) => {
    const saved: string[] = [];
    setBusy(true);
    setError('');
    try {
      for (const content of lines) {
        const requestId = importIntents.current.get(content) ?? newRequestId();
        importIntents.current.set(content, requestId);
        await api('/api/memories', { content, requestId });
        importIntents.current.delete(content);
        saved.push(content);
      }
      setEditing(undefined);
    } catch (e) {
      setError(`已确认 ${saved.length} 条；“${lines[saved.length]}”保存结果未确认：${(e as Error).message}`);
    } finally {
      await load().catch(() => undefined);
      setBusy(false);
    }
    return saved;
  };
  return (
    <section className="settings-group settings-memory">
      <h3>所有助手共用</h3>
      <p className="settings-note">{INTRO}</p>
      <div className="settings-card">
        {!memories && <p className="settings-note">正在读取…</p>}
        {memories?.length === 0 && !editing && <p className="settings-note">还没有共用的记忆。</p>}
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
              onSave={draft => {
                const requestId = intentRequestId(addIntent, JSON.stringify(draft));
                void act(async () => {
                  await api('/api/memories', { ...draft, requestId });
                  addIntent.current = undefined;
                });
              }}
            />
          </div>
        )}
        {editing === 'import' && memories && (
          <div className="settings-row connector-row">
            <MemoryImport
              existing={memories.map(memory => memory.content)}
              uncertain={new Set(importIntents.current.keys())}
              room={SHARED_MEMORY_MAX_ENTRIES - memories.length}
              busy={busy}
              onCancel={() => setEditing(undefined)}
              onAdd={importLines}
            />
          </div>
        )}
      </div>
      {!editing && (memories?.length ?? 0) < SHARED_MEMORY_MAX_ENTRIES && (
        <div className="settings-add-actions">
          <button className="settings-button" disabled={busy || !memories} onClick={() => {
            addIntent.current = undefined;
            setEditing('new');
          }}>添加记忆</button>
          <button className="settings-button" disabled={busy || !memories} onClick={() => {
            importIntents.current.clear();
            setEditing('import');
          }}>从其他 AI 导入</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
