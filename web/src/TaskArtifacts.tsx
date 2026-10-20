import { useState } from 'react';
import type { TaskRecord } from '../../src/contracts/domain';

const COPY_FEEDBACK_MS = 2000;
export type CopyState = 'idle' | 'copied' | 'failed';
const COPY_LABELS: Record<CopyState, string> = { idle: '复制全文', copied: '已复制', failed: '复制失败，请下载' };

export async function copyText(clipboard: Pick<Clipboard, 'writeText'> | undefined, text: string): Promise<CopyState> {
  try {
    if (!clipboard) return 'failed';
    await clipboard.writeText(text);
    return 'copied';
  } catch {
    // Clipboard access can be denied (insecure origin, permissions); the download link stays available.
    return 'failed';
  }
}

export function CopyResultButton({ text }: { text: string }) {
  const [state, setState] = useState<CopyState>('idle');
  async function copy() {
    setState(await copyText(navigator.clipboard, text));
    window.setTimeout(() => setState('idle'), COPY_FEEDBACK_MS);
  }
  return (
    <button type="button" className="task-artifact-copy" onClick={() => void copy()} aria-live="polite">
      {COPY_LABELS[state]}
    </button>
  );
}

export function TaskArtifactLink({ task }: { task: TaskRecord }) {
  if (task.status !== 'succeeded' || !task.response?.trim()) return null;
  return (
    <div className="task-artifact-actions">
      <CopyResultButton text={task.response} />
      <a className="task-artifact-link" href={`/api/tasks/${encodeURIComponent(task.taskId)}/artifact`} download>
        下载成果 Markdown <span aria-hidden="true">↓</span>
      </a>
    </div>
  );
}

export function TaskLibrarySnapshot({ task }: { task: TaskRecord }) {
  if (!task.libraryContext?.length) return null;
  // The snapshot can hold more notes than were attached; the assistant may still search those.
  const attached = new Set(task.libraryContext.map(note => note.id));
  const searchable = (task.librarySnapshot ?? []).filter(note => !attached.has(note.noteId));
  return (
    <details className="task-library-snapshot">
      <summary>
        输入资料快照 <span>{task.libraryContext.length}</span>
      </summary>
      <p>保留提交任务时的内容与版本。资料是背景信息，结论仍需核对。</p>
      {searchable.length > 0 && (
        <p>另有 {searchable.length} 篇资料可供助手检索：{searchable.map(note => note.title).join('、')}</p>
      )}
      {task.libraryContext.map(note => (
        <details className="snapshot-note" key={note.id}>
          <summary>
            <strong>{note.title}</strong>
            <span>
              {note.attachment ? '本次附件 · ' : ''}v{note.revision ?? 1}
              {note.truncated ? ' · 已截断至 2,000 字' : note.truncated === false ? ' · 完整快照' : ' · 保存的片段'}
            </span>
          </summary>
          {note.fileName && <small>{note.fileName}</small>}
          <pre>{note.content}</pre>
        </details>
      ))}
    </details>
  );
}

export function TaskArtifacts({ task }: { task: TaskRecord }) {
  return (
    <div className="task-artifacts">
      <TaskArtifactLink task={task} />
      <TaskLibrarySnapshot task={task} />
    </div>
  );
}
