import { useRef, useState } from 'react';
import { intentRequestId, type RequestIntent } from './request-id';
import type { BotMemory } from '../../src/contracts/domain';
import { MEMORY_MAX_CHARACTERS, MEMORY_MAX_ENTRIES, MEMORY_WHEN_MAX } from '../../src/contracts/memory';

type MemorySectionProps = {
  memories: BotMemory[];
  disabled: boolean;
  /** Resolve to whether the save went through; a failed save keeps the form and its text. */
  onAdd: (content: string, when: string, requestId: string) => Promise<boolean>;
  onEdit: (memory: BotMemory, content: string, when: string) => Promise<boolean>;
  onDelete: (memory: BotMemory) => Promise<boolean>;
};

// Text, not a link: Settings → 记忆 has one entry, the settings dialog.
const CAPTION =
  `只保存你确认过的内容；新任务会带上提交时的记忆。最多 ${MEMORY_MAX_ENTRIES} 条，每条 ${MEMORY_MAX_CHARACTERS} 字内。` +
  '所有助手共用的记忆在设置 → 记忆里。';

function when(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const WHEN_PLACEHOLDER = '例如：写周报时；留空表示总是使用';

export function WhenField({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  return (
    <label>
      什么时候用（可选）
      <input
        value={value}
        maxLength={MEMORY_WHEN_MAX}
        placeholder={WHEN_PLACEHOLDER}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
      />
    </label>
  );
}

/** What this Bot remembers: every entry is visible, editable and deletable, and nothing is saved without the user. */
export function MemorySection({ memories, disabled, onAdd, onEdit, onDelete }: MemorySectionProps) {
  const [draft, setDraft] = useState<{ content: string; when: string }>();
  // The revision the editor opened from, so a change saved elsewhere meanwhile is a conflict, not overwritten.
  const [editing, setEditing] = useState<{ id: string; content: string; when: string; revision: number }>();
  // Deleting cannot be undone, so it takes a second click, like a shared memory in Settings → 记忆.
  const [deleting, setDeleting] = useState<string>();
  const addIntent = useRef<RequestIntent>(undefined);
  return (
    <section className="details-section memory-section">
      <div className="details-section-heading">
        <h3>
          记忆 <span>{memories.length}</span>
        </h3>
        <button aria-label="添加记忆" disabled={disabled || draft !== undefined} onClick={() => {
          addIntent.current = undefined;
          setDraft({ content: '', when: '' });
        }}>
          ＋
        </button>
      </div>
      <p className="details-caption">{CAPTION}</p>
      {draft !== undefined && (
        <form
          className="details-form memory-form"
          onSubmit={e => {
            e.preventDefault();
            const requestId = intentRequestId(addIntent, JSON.stringify(draft));
            void onAdd(draft.content, draft.when, requestId).then(saved => {
              if (saved) setDraft(undefined);
            });
          }}
        >
          <label>
            记住什么
            <textarea
              value={draft.content}
              maxLength={MEMORY_MAX_CHARACTERS}
              required
              disabled={disabled}
              onChange={e => setDraft({ ...draft, content: e.target.value })}
            />
          </label>
          <WhenField value={draft.when} disabled={disabled} onChange={when => setDraft({ ...draft, when })} />
          <div className="routine-form-actions">
            <button className="details-primary" disabled={disabled || !draft.content.trim()}>
              保存记忆
            </button>
            <button type="button" disabled={disabled} onClick={() => setDraft(undefined)}>
              取消
            </button>
          </div>
        </form>
      )}
      {memories.length === 0 && draft === undefined && (
        <p className="details-empty">还没有记忆。在聊天里说“记住……”，确认后会出现在这里。</p>
      )}
      {memories.map(memory => (
        <article className="details-entry memory-entry" key={memory.id}>
          {editing?.id === memory.id ? (
            <form
              className="details-form memory-form"
              onSubmit={e => {
                e.preventDefault();
                void onEdit({ ...memory, revision: editing.revision }, editing.content, editing.when).then(saved => {
                  if (saved) setEditing(undefined);
                });
              }}
            >
              <textarea
                value={editing.content}
                maxLength={MEMORY_MAX_CHARACTERS}
                required
                disabled={disabled}
                aria-label="记忆内容"
                onChange={e => setEditing({ ...editing, content: e.target.value })}
              />
              <WhenField value={editing.when} disabled={disabled} onChange={when => setEditing({ ...editing, when })} />
              <div className="routine-form-actions">
                <button className="details-primary" disabled={disabled || !editing.content.trim()}>
                  保存 · v{editing.revision + 1}
                </button>
                <button type="button" disabled={disabled} onClick={() => setEditing(undefined)}>
                  取消
                </button>
              </div>
            </form>
          ) : (
            <>
              <p>{memory.content}</p>
              <small>
                {memory.when && `适用：${memory.when} · `}v{memory.revision} · {when(memory.updatedAt)}
              </small>
              <div className="routine-entry-actions">
                <button
                  disabled={disabled}
                  aria-label="编辑记忆"
                  onClick={() => {
                    setDeleting(undefined);
                    setEditing({ id: memory.id, content: memory.content, when: memory.when ?? '', revision: memory.revision });
                  }}
                >
                  编辑
                </button>
                {deleting === memory.id ? (
                  <button
                    disabled={disabled}
                    aria-label={`确认删除记忆：${memory.content}`}
                    onClick={() => void onDelete(memory).then(() => setDeleting(undefined))}
                  >
                    确认删除
                  </button>
                ) : (
                  <button disabled={disabled} aria-label="删除记忆" onClick={() => setDeleting(memory.id)}>
                    删除
                  </button>
                )}
              </div>
            </>
          )}
        </article>
      ))}
    </section>
  );
}
