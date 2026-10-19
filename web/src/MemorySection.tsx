import { useState } from 'react';
import type { BotMemory } from '../../src/contracts/domain';
import { MEMORY_MAX_CHARACTERS, MEMORY_MAX_ENTRIES } from '../../src/contracts/memory';

type MemorySectionProps = {
  memories: BotMemory[];
  disabled: boolean;
  /** Resolve to whether the save went through; a failed save keeps the form and its text. */
  onAdd: (content: string) => Promise<boolean>;
  onEdit: (memory: BotMemory, content: string) => Promise<boolean>;
  onDelete: (memory: BotMemory) => Promise<boolean>;
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** What this Bot remembers: every entry is visible, editable and deletable, and nothing is saved without the user. */
export function MemorySection({ memories, disabled, onAdd, onEdit, onDelete }: MemorySectionProps) {
  const [draft, setDraft] = useState<string>();
  // The revision the editor opened from, so a change saved elsewhere meanwhile is a conflict, not overwritten.
  const [editing, setEditing] = useState<{ id: string; content: string; revision: number }>();
  return (
    <section className="details-section memory-section">
      <div className="details-section-heading">
        <h3>
          记忆 <span>{memories.length}</span>
        </h3>
        <button aria-label="添加记忆" disabled={disabled || draft !== undefined} onClick={() => setDraft('')}>
          ＋
        </button>
      </div>
      <p className="details-caption">
        只保存你确认过的内容；新任务会带上提交时的记忆。最多 {MEMORY_MAX_ENTRIES} 条，每条 {MEMORY_MAX_CHARACTERS} 字内。
      </p>
      {draft !== undefined && (
        <form
          className="details-form memory-form"
          onSubmit={e => {
            e.preventDefault();
            void onAdd(draft).then(saved => {
              if (saved) setDraft(undefined);
            });
          }}
        >
          <label>
            记住什么
            <textarea
              value={draft}
              maxLength={MEMORY_MAX_CHARACTERS}
              required
              disabled={disabled}
              onChange={e => setDraft(e.target.value)}
            />
          </label>
          <div className="routine-form-actions">
            <button className="details-primary" disabled={disabled || !draft.trim()}>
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
                void onEdit({ ...memory, revision: editing.revision }, editing.content).then(saved => {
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
                v{memory.revision} · {when(memory.updatedAt)}
              </small>
              <div className="routine-entry-actions">
                <button
                  disabled={disabled}
                  aria-label="编辑记忆"
                  onClick={() => setEditing({ id: memory.id, content: memory.content, revision: memory.revision })}
                >
                  编辑
                </button>
                <button disabled={disabled} aria-label="删除记忆" onClick={() => void onDelete(memory)}>
                  删除
                </button>
              </div>
            </>
          )}
        </article>
      ))}
    </section>
  );
}
