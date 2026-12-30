import { useState } from 'react';
import type { ListedDelegation } from '../../src/tasks/delegation-report';
import { requestsWebSource, webSourceGap } from '../../src/contracts/delegation-web';
import { api } from './api';
import { MessageContent } from './MessageContent';
import { TaskArtifactLink } from './TaskArtifacts';

/** The excerpt is the specialist's own text, never a second model call. */
export function shortReport(value: string) {
  const line = value.slice(0, 300).replace(/^[#*>\s-]+/u, '').replaceAll('**', '').replace(/\s+/gu, ' ').trim();
  const chars = Array.from(line);
  return chars.length > 96 ? chars.slice(0, 96).join('') + '…' : line;
}

/** A returned answer is distinct from opening a source. Only use the reading receipts for this child. */
export function unverifiedWebRequest(child: ListedDelegation) {
  if (!child.report || child.report.sources.length || child.messageRecalledAt) return false;
  return requestsWebSource(child.prompt);
}

export function DelegationReport({ child, name }: { child: ListedDelegation; name: string }) {
  const [loaded, setLoaded] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const { report, response, parentTaskId, taskId } = child;
  const brief = report?.excerpt ?? response;
  const full = response ?? loaded;
  const notes = child.libraryContext ?? [];
  const gaps = [];
  if (child.responseTruncated) gaps.push('回复未完整生成');
  if (report?.materialTruncated || notes.some(note => note.truncated)) gaps.push('交办材料有截断');
  for (const prior of child.priorDelegations ?? []) {
    if (prior.status !== 'succeeded') gaps.push(prior.botName + '未完成');
    else if (prior.truncated) gaps.push(prior.botName + '的回复有截断');
  }
  if (!brief?.trim()) gaps.push('没有收到文字回复');
  if (unverifiedWebRequest(child)) gaps.push(webSourceGap(child.capabilities?.web));
  else if (!report?.sources.length && !notes.length) gaps.push('未找到可回看的读取记录');

  async function open() {
    if (full || loading || !parentTaskId || !report?.excerpt) return;
    setError(false);
    setLoading(true);
    try {
      const data = await api<{ response: string }>(
        '/api/tasks/' + encodeURIComponent(parentTaskId) + '/delegations/' + encodeURIComponent(taskId) + '/result',
      );
      setLoaded(data.response);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  return <>
    {brief && <p className="delegation-brief">摘要 · <bdi>{shortReport(brief)}</bdi></p>}
    {!!notes.length && <p className="delegation-input">
      收到资料 · {notes.slice(0, 2).map(note => note.title + (note.revision ? ' v' + note.revision : '')).join('、')}
      {notes.length > 2 && '等 ' + notes.length + ' 项'}（见输入资料快照）
    </p>}
    {!!report?.sources.length && <p className="delegation-sources">
      已读网页 · {report.sources.map((url, i) =>
        <a key={url} href={url} target="_blank" rel="noopener noreferrer">{i + 1}. {new URL(url).hostname} ↗</a>)}
    </p>}
    {!!gaps.length && <p className="delegation-gap">待核 · {gaps.join('，')}</p>}
    {brief && <details className="delegation-result" onToggle={event => {
      if (event.target === event.currentTarget && event.currentTarget.open) void open();
    }}>
      <summary>查看「{name}」的成果</summary>
      {full && <>
        <MessageContent content={full} />
        <TaskArtifactLink task={{ ...child, response: full }} />
      </>}
      {loading && <p role="status">正在读取完整回复…</p>}
      {error && <p role="alert">暂时无法查看回复。<button type="button" onClick={() => void open()}>重试</button></p>}
    </details>}
  </>;
}
