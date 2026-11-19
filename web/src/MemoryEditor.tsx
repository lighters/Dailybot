import { Input } from '@ui-sdk/react/input';
import { Textarea } from '@ui-sdk/react/textarea';
import { useState } from 'react';
import type { SharedMemory } from '../../src/contracts/domain';
import { MEMORY_MAX_CHARACTERS, MEMORY_WHEN_MAX } from '../../src/contracts/memory';
import { ApiError } from './api';
import { SettingsButton } from './SettingsButton';
import { shanghaiTime } from './shanghai-time';

type MemoryDraft = { content: string; when: string };

function versionLabel(revision: number) {
  return `第 ${revision} 版`;
}

export function memoryMetadata(memory: Pick<SharedMemory, 'when' | 'revision' | 'updatedAt'>) {
  return [memory.when && `适用：${memory.when}`, versionLabel(memory.revision), shanghaiTime(memory.updatedAt)]
    .filter(Boolean).join(' · ');
}

type EditConflict = 'conflict' | 'conflict-unread';
export type MemoryEditResult = boolean | EditConflict;
const CONFLICT_COPY: Record<EditConflict, string> = {
  conflict: '这条记忆已在别处更新，本次修改未保存。可以复制草稿，再取消并重新编辑。',
  'conflict-unread': '这条记忆已在别处更新，本次修改未保存。暂时无法读取最新版，请复制草稿，恢复连接后重新打开此页。',
};

// The editor keeps its original revision even when its parent reads back a newer record.
export async function saveMemoryRevision(
  write: () => Promise<unknown>,
  reload: (writeConfirmed: boolean) => Promise<boolean>,
  setBusy: (busy: boolean) => void,
): Promise<MemoryEditResult> {
  setBusy(true);
  try {
    try {
      await write();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
      return await reload(false) ? 'conflict' : 'conflict-unread';
    }
    await reload(true);
    return true;
  } finally {
    setBusy(false);
  }
}

type MemoryEditorProps = {
  initial?: MemoryDraft;
  revision?: number;
  busy: boolean;
  onSave: (draft: MemoryDraft) => void | Promise<void | MemoryEditResult>;
  onCancel: () => void;
};

export function MemoryEditor({ initial, revision, busy, onSave, onCancel }: MemoryEditorProps) {
  const [draft, setDraft] = useState<MemoryDraft>(initial ?? { content: '', when: '' });
  const [conflict, setConflict] = useState<EditConflict>();
  const [error, setError] = useState('');
  const canSave = !conflict && !busy && Boolean(draft.content.trim());
  return (
    <form className="memory-form" onSubmit={async event => {
      event.preventDefault();
      if (!canSave) return;
      setError('');
      try {
        const result = await onSave(draft);
        if (typeof result === 'string') setConflict(result);
      } catch (cause) {
        setError(cause instanceof ApiError ? cause.message : '保存结果未确认，请检查连接后重新读取记忆。');
      }
    }}>
      <label>
        记住什么
        <Textarea
          value={draft.content}
          maxLength={MEMORY_MAX_CHARACTERS}
          required
          rows={3}
          disabled={busy}
          onChange={event => setDraft({ ...draft, content: event.target.value })}
        />
      </label>
      <label>
        什么时候用（可选）
        <Input
          value={draft.when}
          maxLength={MEMORY_WHEN_MAX}
          placeholder="例如：写周报时；留空表示总是使用"
          disabled={busy}
          onChange={event => setDraft({ ...draft, when: event.target.value })}
        />
      </label>
      {(conflict || error) && (
        <div className="memory-form-error" role="alert">{conflict ? CONFLICT_COPY[conflict] : error}</div>
      )}
      <div className="memory-form-actions">
        <SettingsButton type="button" disabled={busy} onClick={onCancel}>取消</SettingsButton>
        <SettingsButton type="submit" className="primary" busy={busy} disabled={!canSave}>
          {revision === undefined ? '保存记忆' : `保存 · ${versionLabel(revision + 1)}`}
        </SettingsButton>
      </div>
    </form>
  );
}
