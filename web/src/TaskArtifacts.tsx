import { withDigest } from '../../src/contracts/digest';
import { useState } from 'react';
import type { TaskRecord } from '../../src/contracts/domain';
import { api } from './api';

const COPY_FEEDBACK_MS = 2000;
export type CopyState = 'idle' | 'copied' | 'failed';
type ResultCopyState = CopyState | 'plain-copied';
const COPY_LABELS: Record<ResultCopyState, string> = {
  idle: '复制全文', copied: '已复制', 'plain-copied': '已复制纯文本', failed: '复制失败，请下载',
};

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

type ResultClipboard = Pick<Clipboard, 'writeText'> & Partial<Pick<Clipboard, 'write'>>;

export async function copyResult(clipboard: ResultClipboard | undefined, text: string): Promise<ResultCopyState> {
  const Item = globalThis.ClipboardItem;
  if (clipboard?.write && Item && (!Item.supports || Item.supports('text/html'))) {
    try {
      const html = import('./ResultDocument').then(({ resultClipboardHtml }) =>
        new Blob([resultClipboardHtml(text)], { type: 'text/html' }));
      // Attach a rejection handler before write: denial or a constructor error may leave this Blob unread.
      const rendered = html.then(() => true, () => false);
      // Safari requires write during the click's activation; ClipboardItem accepts the lazy Blob promise.
      await clipboard.write([new Item({
        'text/html': html,
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })]);
      if (await rendered) return 'copied';
    } catch {
      // Some browsers allow plain text but deny HTML or ClipboardItem; report the fallback separately.
    }
  }
  return await copyText(clipboard, text) === 'copied' ? 'plain-copied' : 'failed';
}

export function CopyResultButton({ text, idleLabel }: { text: string; idleLabel?: string }) {
  const [state, setState] = useState<ResultCopyState>('idle');
  async function copy() {
    setState(await copyResult(navigator.clipboard, text));
    window.setTimeout(() => setState('idle'), COPY_FEEDBACK_MS);
  }
  return (
    <button type="button" className="task-artifact-copy" onClick={() => void copy()} aria-live="polite">
      {state === 'idle' && idleLabel ? idleLabel : COPY_LABELS[state]}
    </button>
  );
}

export function TaskArtifactLink({ task }: { task: TaskRecord }) {
  if (task.status !== 'succeeded' || !task.response?.trim()) return null;
  return (
    <div className="task-artifact-actions">
      <CopyResultButton text={withDigest(task.response, task.digest)} />
      <a className="task-artifact-link" href={`/api/tasks/${encodeURIComponent(task.taskId)}/artifact`} download>
        下载成果 Markdown <span aria-hidden="true">↓</span>
      </a>
    </div>
  );
}

export function TaskLibrarySnapshot({ task: listed }: { task: TaskRecord }) {
  // The chat lists notes without their text; opening the snapshot reads the task once to show it.
  const [full, setFull] = useState<TaskRecord>();
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const task = full?.taskId === listed.taskId ? full : listed;
  if (!task.libraryContext?.length) return null;
  // The snapshot can hold more notes than were attached; the assistant may still search those.
  const attached = new Set(task.libraryContext.map(note => note.id));
  const searchable = (task.librarySnapshot ?? []).filter(note => !attached.has(note.noteId));
  const load = (open: boolean) => {
    if (!open || loading || !task.libraryContext?.some(note => note.omitted)) return;
    setLoading(true);
    setLoadError('');
    api<TaskRecord>(`/api/tasks/${encodeURIComponent(task.taskId)}`)
      .then(setFull)
      .catch(() => setLoadError('资料内容读取失败，请稍后再展开'))
      .finally(() => setLoading(false));
  };
  return (
    <details
      className="task-library-snapshot"
      // Each note is a nested <details> whose toggle bubbles here; only the snapshot's own opening loads.
      onToggle={event => event.target === event.currentTarget && load(event.currentTarget.open)}
    >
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
          {note.omitted ? <p>{loadError || '正在读取…'}</p> : <pre>{note.content}</pre>}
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
