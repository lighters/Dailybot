import { useRef, useState } from 'react';
import { intentRequestId, type RequestIntent } from './request-id';
import { MemoryEditor, memoryMetadata, type MemoryEditResult } from './MemoryEditor';
import type { BotMemory } from '../../src/contracts/domain';
import { MEMORY_MAX_CHARACTERS, MEMORY_MAX_ENTRIES } from '../../src/contracts/memory';

type MemorySectionProps = {
  memories: BotMemory[];
  disabled: boolean;
  onCancel?: () => void;
  /** Resolve to whether the save went through; a failed save keeps the form and its text. */
  onAdd: (content: string, when: string, requestId: string, layer?: BotMemory['layer']) => Promise<boolean>;
  onEdit: (memory: BotMemory, content: string, when: string, layer?: BotMemory['layer']) => Promise<MemoryEditResult>;
  onDelete: (memory: BotMemory) => Promise<boolean>;
};

const CAPTION =
  `仅这个助手使用，最多 ${MEMORY_MAX_ENTRIES} 条，每条 ${MEMORY_MAX_CHARACTERS} 字。短期安排到期后不再带入新任务。` +
  '要让所有助手使用，请到「设置 → 共用记忆」添加。';

/** What this Bot remembers: every entry is visible, editable and deletable, and nothing is saved without the user. */
export function MemorySection({ memories, disabled, onAdd, onEdit, onDelete, onCancel }: MemorySectionProps) {
  const [adding, setAdding] = useState(false);
  // The revision the editor opened from, so a change saved elsewhere meanwhile is a conflict, not overwritten.
  const [editing, setEditing] = useState<BotMemory>();
  // Deleting cannot be undone, so it takes a second click, like a shared memory in Settings → 记忆.
  const [deleting, setDeleting] = useState<string>();
  const addIntent = useRef<RequestIntent>(undefined);
  const rowActionsDisabled = disabled || adding || Boolean(editing);
  return (
    <section className="details-section memory-section">
      <div className="details-section-heading">
        <h3>
          记忆 <span>{memories.length}</span>
        </h3>
        <button aria-label="添加记忆" disabled={rowActionsDisabled} onClick={() => {
          addIntent.current = undefined;
          setAdding(true);
        }}>
          ＋
        </button>
      </div>
      <p className="details-caption">{CAPTION}</p>
      {adding && (
        <MemoryEditor
          busy={disabled}
          onCancel={() => { setAdding(false); onCancel?.(); }}
          onSave={draft => {
            const requestId = intentRequestId(addIntent, JSON.stringify(draft));
            void onAdd(draft.content, draft.when, requestId, draft.layer).then(saved => {
              if (saved) setAdding(false);
            });
          }}
        />
      )}
      {memories.length === 0 && !adding && (
        <p className="details-empty">还没有记忆。在聊天里说“记住……”，确认后会出现在这里。</p>
      )}
      {memories.map(memory => (
        <article className="details-entry memory-entry" key={memory.id}>
          {editing?.id === memory.id ? (
            <MemoryEditor
              initial={{ content: editing.content, when: editing.when ?? '', layer: editing.layer }}
              revision={editing.revision}
              busy={disabled}
              onCancel={() => { setEditing(undefined); onCancel?.(); }}
              onSave={async draft => {
                const result = await onEdit(editing, draft.content, draft.when, draft.layer);
                if (result === true) setEditing(undefined);
                return result;
              }}
            />
          ) : (
            <>
              <p>{memory.content}</p>
              <small>{memoryMetadata(memory)}</small>
              <div className="routine-entry-actions">
                <button
                  disabled={rowActionsDisabled}
                  aria-label="编辑记忆"
                  onClick={() => {
                    setDeleting(undefined);
                    setEditing(memory);
                  }}
                >
                  编辑
                </button>
                {deleting === memory.id ? (
                  <button
                    disabled={rowActionsDisabled}
                    aria-label={`确认删除记忆：${memory.content}`}
                    onClick={() => void onDelete(memory).then(() => setDeleting(undefined))}
                  >
                    确认删除
                  </button>
                ) : (
                  <button
                    disabled={rowActionsDisabled}
                    aria-label="删除记忆"
                    onClick={() => setDeleting(memory.id)}
                  >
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
