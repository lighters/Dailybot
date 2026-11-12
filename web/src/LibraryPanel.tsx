import { useRef, useState } from 'react';
import { Icon } from './icons';
import { api, ApiError } from './api';
import { newRequestId } from './request-id';
import { readLibraryFile, type LibraryImport } from './library-import';
import { LIBRARY_DOCUMENT_CHARACTERS } from '../../src/contracts/library-context';
import type { LibraryDocument } from '../../src/contracts/domain';
import { ACCEPTED_FILES } from './library-import';

export type LibraryEntry = {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  revision?: number;
  fileName?: string;
  updatedAt?: string;
  document?: LibraryDocument;
  fromResult?: { taskId: string; version: number };
};
const DOCUMENT_KINDS: Record<LibraryDocument['kind'], string> = { pdf: 'PDF', docx: 'Word' };
export function documentSummary(document: LibraryDocument): string {
  const parts = [DOCUMENT_KINDS[document.kind]];
  if (document.pages !== undefined) parts.push(`${document.pages} 页`);
  parts.push(`${document.characters.toLocaleString('en-US')} 字`);
  if (document.truncated) parts.push(`只保留前 ${LIBRARY_DOCUMENT_CHARACTERS.toLocaleString('en-US')} 字`);
  return parts.join(' · ');
}
type Editor = { id?: string; title: string; content: string; revision: number; limit: number };
function date(value: string) {
  return new Date(value).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const shanghaiDay = (value: Date) => value.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
const changedAt = (note: LibraryEntry) => note.updatedAt ?? note.createdAt;

type LibraryGroup = { label: '今天' | '本周' | '更早'; entries: LibraryEntry[] };

/** Groups by last change on the Shanghai calendar, newest first, like Grok Bot's Library. */
export function groupByRecency(entries: readonly LibraryEntry[], now: Date): LibraryGroup[] {
  const groups: LibraryGroup[] = [
    { label: '今天', entries: [] },
    { label: '本周', entries: [] },
    { label: '更早', entries: [] },
  ];
  const sorted = [...entries].sort((a, b) => Date.parse(changedAt(b)) - Date.parse(changedAt(a)));
  for (const entry of sorted) {
    const at = new Date(changedAt(entry));
    const index = shanghaiDay(at) === shanghaiDay(now) ? 0 : now.getTime() - at.getTime() < WEEK_DAYS * DAY_MS ? 1 : 2;
    groups[index].entries.push(entry);
  }
  return groups.filter(group => group.entries.length > 0);
}

export function fileKind(note: LibraryEntry): string {
  if (note.document) return DOCUMENT_KINDS[note.document.kind] === 'Word' ? 'DOC' : 'PDF';
  const extension = note.fileName?.split('.').pop();
  return note.fileName && extension ? extension.toUpperCase() : '笔记';
}

export function LibraryNoteCard({
  note,
  botId,
  busy,
  active,
  onEdit,
  onDelete,
}: {
  note: LibraryEntry;
  botId: string;
  busy: boolean;
  active: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <article className="details-entry library-note">
      <div className="details-entry-heading">
        <strong>{note.title}</strong>
        <span className="library-revision">v{note.revision ?? 1}</span>
      </div>
      {note.fileName && <small className="library-source">{note.fileName}</small>}
      {note.document && <small className="library-document">{documentSummary(note.document)}</small>}
      <p className="details-note-content">{note.content}</p>
      <small>{date(note.updatedAt ?? note.createdAt)}</small>
      <div className="library-note-actions">
        <button disabled={busy || !active} onClick={onEdit} aria-label={`编辑 ${note.title}`}>
          编辑
        </button>
        <a href={`/api/bots/${encodeURIComponent(botId)}/library/${encodeURIComponent(note.id)}/download`} download>
          {note.document ? '下载原文件' : '下载原文'}
        </a>
        <button disabled={busy || !active} onClick={onDelete} aria-label={`删除 ${note.title}`}>
          删除
        </button>
      </div>
    </article>
  );
}

export function LibraryPanel({
  botId,
  entries,
  readState,
  active,
  onRefresh,
}: {
  botId: string;
  entries?: LibraryEntry[];
  readState?: 'loading' | 'ready' | 'unavailable';
  active: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [editor, setEditor] = useState<Editor>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingFile, setPendingFile] = useState<LibraryImport>();
  const [importFailed, setImportFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<LibraryEntry>();
  const fileInput = useRef<HTMLInputElement>(null);
  const createIntent = useRef<{ signature: string; id: string } | undefined>(undefined);
  const importIntent = useRef<{ signature: string; id: string } | undefined>(undefined);
  const [opened, setOpened] = useState<string>();
  function requestId(ref: typeof createIntent, signature: string) {
    if (ref.current?.signature !== signature) ref.current = { signature, id: newRequestId() };
    return ref.current.id;
  }
  async function mutate(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function openEditor(note?: LibraryEntry) {
    setError('');
    setConflict(false);
    setLatest(undefined);
    const limit = note?.document ? LIBRARY_DOCUMENT_CHARACTERS : 12000;
    setEditor({ id: note?.id, title: note?.title ?? '', content: note?.content ?? '', revision: note?.revision ?? 1, limit });
  }
  // Lists carry only a preview of a document's text; the editor needs all of it.
  async function openDocumentEditor(note: LibraryEntry) {
    const full = await api<LibraryEntry>(`/api/bots/${encodeURIComponent(botId)}/library/${encodeURIComponent(note.id)}`);
    openEditor(full);
  }
  async function loadLatest() {
    let value: LibraryEntry | undefined;
    try {
      value = await api<LibraryEntry>(`/api/bots/${encodeURIComponent(botId)}/library/${encodeURIComponent(editor?.id ?? '')}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) value = undefined;
      else throw e;
    }
    if (!value) throw new Error('这条资料已被删除。你的草稿仍保留，可取消编辑后另存为新笔记。');
    setLatest(value);
    await onRefresh();
  }
  async function saveEditor() {
    if (!editor || conflict) return;
    const body = { title: editor.title, content: editor.content };
    try {
      if (editor.id)
        await api(
          `/api/bots/${encodeURIComponent(botId)}/library/${encodeURIComponent(editor.id)}`,
          { expectedRevision: editor.revision, patch: body },
          'PATCH',
        );
      else
        await api(`/api/bots/${encodeURIComponent(botId)}/library`, { ...body, requestId: requestId(createIntent, JSON.stringify(body)) });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && editor.id) {
        setConflict(true);
        setLatest(undefined);
        throw new Error('这条资料已更新。请重新加载最新版本，合并你的修改后再保存。草稿已保留。');
      }
      throw e;
    }
    createIntent.current = undefined;
    setEditor(undefined);
    await onRefresh();
  }
  async function importFile() {
    if (!pendingFile) return;
    const route = 'kind' in pendingFile ? 'import-document' : 'import';
    const body = 'kind' in pendingFile ? { fileName: pendingFile.fileName, bytes: pendingFile.bytes } : pendingFile;
    try {
      const id = requestId(importIntent, JSON.stringify(body));
      await api(`/api/bots/${encodeURIComponent(botId)}/library/${route}`, { ...body, requestId: id });
    } catch (e) {
      setImportFailed(true);
      throw e;
    }
    importIntent.current = undefined;
    setPendingFile(undefined);
    setImportFailed(false);
    await onRefresh();
  }
  return (
    <section className="panel-group library-panel">
      <div className="library-actions">
        <button disabled={busy || !active} aria-label="添加资料笔记" onClick={() => openEditor()}>
          <Icon name="plus"/>笔记
        </button>
        <button disabled={busy || !active} onClick={() => fileInput.current?.click()}>
          <Icon name="download"/>导入文件
        </button>
      </div>
      <input
        ref={fileInput}
        className="library-file-input"
        type="file"
        accept={ACCEPTED_FILES}
        aria-label="选择要导入的资料文件"
        disabled={busy || !active}
        onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file)
            void mutate(async () => {
              setPendingFile(undefined);
              setImportFailed(false);
              const value = await readLibraryFile(file);
              setPendingFile(value);
              setImportFailed(false);
            });
        }}
      />
      {error && (
        <p className="details-error library-error" role="alert">
          {error}
        </p>
      )}
      {pendingFile && (
        <div className="library-import-preview">
          <strong>{pendingFile.fileName}</strong>
          <small>
            {'kind' in pendingFile
              ? `${DOCUMENT_KINDS[pendingFile.kind]} 文档 · 导入时提取文字，并保留原文件`
              : `${pendingFile.content.length.toLocaleString('zh-CN')} 字 · 导入后可编辑`}
          </small>
          <div className="library-form-actions">
            <button className="details-primary" disabled={busy || !active} onClick={() => void mutate(importFile)}>
              {busy ? '正在导入…' : importFailed ? '重试导入' : '导入资料'}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setPendingFile(undefined);
                setError('');
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}
      {editor && (
        <form
          className="details-form library-editor"
          onSubmit={e => {
            e.preventDefault();
            void mutate(saveEditor);
          }}
        >
          <label>
            标题
            <input
              value={editor.title}
              maxLength={120}
              required
              disabled={busy}
              onChange={e => setEditor({ ...editor, title: e.target.value })}
            />
          </label>
          <label>
            {conflict ? '你的修改（请合并最新内容）' : '内容'}
            <textarea
              value={editor.content}
              maxLength={editor.limit}
              required
              disabled={busy}
              onChange={e => setEditor({ ...editor, content: e.target.value })}
            />
          </label>
          {conflict && (
            <div className="library-conflict">
              <button type="button" disabled={busy} onClick={() => void mutate(loadLatest)}>
                重新加载最新版本
              </button>
              {latest && (
                <>
                  <p>
                    最新资料 · v{latest.revision ?? 1} · {latest.title}
                  </p>
                  <pre>{latest.content}</pre>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setEditor({ ...editor, revision: latest.revision ?? 1 });
                      setConflict(false);
                      setError('');
                    }}
                  >
                    已合并修改，继续保存
                  </button>
                </>
              )}
            </div>
          )}
          <div className="library-form-actions">
            <button disabled={busy || conflict || !active} className="details-primary">
              {editor.id ? `保存修改 · v${editor.revision + 1}` : '保存笔记'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditor(undefined);
                setError('');
              }}
            >
              取消
            </button>
          </div>
        </form>
      )}
      {!entries && (
        <p className="details-empty">{readState === 'unavailable' ? '暂时无法读取资料，请返回详情重新加载。' : '正在加载…'}</p>
      )}
      {entries?.length === 0 && (
        <div className="details-empty">
          <span aria-hidden="true">▤</span>
          <p>把常用资料放在这里，任务会保留输入版本。</p>
          <button disabled={busy || !active} onClick={() => openEditor()}>
            添加第一条笔记
          </button>
        </div>
      )}
      {entries && groupByRecency(entries, new Date()).map(group => (
        <div className="library-group" key={group.label}>
          <h4>{group.label}</h4>
          <div className="panel-card">
            {group.entries.map(note => (
              <div key={note.id}>
                <button
                  className="library-row"
                  aria-expanded={opened === note.id}
                  onClick={() => setOpened(opened === note.id ? undefined : note.id)}
                >
                  <span className="library-tile" aria-hidden="true">{fileKind(note)}</span>
                  <span className="library-row-text">
                    <span>{note.title}</span>
                    <small>{note.fromResult ? '来自成果 · ' : ''}{date(changedAt(note))} · 第 {note.revision ?? 1} 版</small>
                  </span>
                </button>
                {opened === note.id && (
                  <LibraryNoteCard
                    note={note}
                    botId={botId}
                    busy={busy}
                    active={active}
                    onEdit={() => {
                      if (note.document) void mutate(() => openDocumentEditor(note));
                      else openEditor(note);
                    }}
                    onDelete={() =>
                      void mutate(async () => {
                        await api(`/api/bots/${encodeURIComponent(botId)}/library/${encodeURIComponent(note.id)}`, {}, 'DELETE');
                        if (editor?.id === note.id) setEditor(undefined);
                        await onRefresh();
                      })
                    }
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      <p className="panel-caption library-caption">
        最近 6 条资料会作为参考随新任务发给助手，每条取前 2,000 字；任务保留提交时的版本。
      </p>
      <p className="details-caption library-import-hint">
        文本 .txt / .md / .csv：UTF-8、64 KiB 内、12,000 字内。文档 .pdf / .docx：8 MiB 内，提取文字并保留前 60,000 字；扫描件暂不支持。
      </p>
    </section>
  );
}
