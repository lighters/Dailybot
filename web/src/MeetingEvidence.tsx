import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  FEEDBACK_LABELS, MEETING_REASON_LIMIT, type MeetingComparison, type MeetingFeedback,
  type MeetingReview, type MeetingRow, type MeetingSource,
} from '../../src/contracts/meeting-evidence';
import { api, ApiError } from './api';
import { subscribeProductEvents } from './events';
import { intentRequestId, type RequestIntent } from './request-id';
import { shanghaiTime } from './shanghai-time';
import './meeting-evidence.css';

const notices = {
  changed: '原文已变化，无法核对当时版本。请重新选择新稿发起任务。',
  partial: '原文被截断，所有字段待核。',
  unavailable: '当时的版本不可用，请检查授权或原件。',
  exact: '',
};

function Source({ source }: { source: MeetingSource }) {
  const local = source.service === '资料' || source.service === '附件';
  return <div className="meeting-source">
    <bdi>{source.service} · {source.title}</bdi>
    <span>{source.revision ? 'v' + source.revision : '平台未提供版本'} · {shanghaiTime(source.readAt, true)}
      {local ? ' 冻结' : ' 读取'}</span>
    {source.scope && <span>文件标注为{source.scope}，仅核对随消息附带的文字。</span>}
    {source.scope && source.state === 'partial'
      ? <strong>内容不完整，所有字段待核。</strong>
      : notices[source.state] && <strong>{notices[source.state]}</strong>}
  </div>;
}

function Field({ row, prior, name }: { row: MeetingRow; prior?: MeetingRow; name: 'owner' | 'due' }) {
  const value = row.claim[name];
  const before = prior?.match[name] && prior.claim[name];
  const changed = !!before && row.match[name] && before !== value;
  const transition = name === 'due' ? /(?:顺延|提前|延期|推迟|改为)(?:至|到)?\s*$/u : /(?:改由|改为|接替者为)\s*$/u;
  const explicitlyChanged = changed && value && row.quotes.some(quote => {
    const index = quote.text.lastIndexOf(value);
    return index > 0 && transition.test(quote.text.slice(0, index));
  });
  const conflict = changed && !explicitlyChanged;
  const pending = !row.match[name] || conflict;
  const display = changed ? before + (conflict ? ' / ' : ' → ') + value : value;
  return <span className={pending ? 'meeting-pending' : ''}>
    {name === 'owner' ? '负责人' : '期限'} <bdi>{display}</bdi>
    {pending && (conflict ? '（两期不同，待核）' : value ? '（待核）' : '待核')}
  </span>;
}

function Edition({ review, previous, title }: { review: MeetingReview; previous?: MeetingReview; title: string }) {
  return <div className="meeting-edition">
    <b>{title}</b>
    {!review.sources.length && <span className="meeting-pending">本次没有可核对的纪要正文。请选择会议文档后重新整理。</span>}
    {review.sources.map((source, index) => <Source key={index} source={source} />)}
    {!review.rows.length && <span className="meeting-pending">未找到能逐项核对的字段。请按「行动项、负责人、期限」逐行整理。</span>}
    {review.rows.map((row, index) => {
      const prior = previous?.rows.filter(item => item.claim.kind === row.claim.kind && item.claim.text === row.claim.text);
      const before = prior?.length === 1 ? prior[0] : undefined;
      const action = row.claim.kind === 'action';
      const label = <>
        <bdi>{action ? '行动项' : row.claim.kind === 'progress' ? '进展' : '决定'} · {row.claim.text}</bdi>
        {(!row.match.text || row.conflict) && <strong>{row.conflict ? '原文有分歧，待核' : '待核'}</strong>}
        {action && <>
          <Field row={row} prior={before} name="owner" />
          <Field row={row} prior={before} name="due" />
        </>}
      </>;
      const omitted = row.omitted && <span className="meeting-pending">部分原话未展示，请对照完整原件。</span>;
      if (!row.quotes.length) return <div key={index} className="meeting-item">{label}{omitted}</div>;
      return <details key={index} className="meeting-row" open={index === 0 || row.conflict}>
        <summary className="meeting-item">{label}</summary>
        {row.quotes.map(quote => <div key={quote.source + ':' + quote.offset} className="meeting-quote">
          <span>{review.sources.length > 1 ? review.sources[quote.source].title + ' · ' : ''}
            原文第 {quote.line} 行 · 位置 {quote.offset + 1}</span>
          <bdi>{quote.text}</bdi>
        </div>)}
        {omitted}
      </details>;
    })}
    {review.omitted && <span className="meeting-pending">只核对了前 {review.rows.length} 项，其余待核。</span>}
  </div>;
}

function Feedback({ taskId, history }: { taskId: string; history: MeetingFeedback[] }) {
  const [entries, setEntries] = useState(history);
  const [decision, setDecision] = useState<MeetingFeedback['decision']>('pending');
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState('');
  const request = useRef<RequestIntent>(undefined);
  const busy = status === 'saving';
  async function save() {
    if (busy) return;
    setStatus('saving');
    try {
      const requestId = intentRequestId(request, JSON.stringify([decision, reason]));
      const result = await api<{ createdAt: string }>('/api/tasks/' + encodeURIComponent(taskId) + '/meeting-feedback',
        { requestId, decision, reason });
      setEntries(log => [...log, { decision, reason: reason.trim(), createdAt: result.createdAt }]);
      setStatus('saved');
      setReason('');
      request.current = undefined;
    } catch { setStatus('failed'); }
  }

  const log = entries.map((entry, index) => <div className="meeting-log" key={index}>
    {shanghaiTime(entry.createdAt, true)} · {FEEDBACK_LABELS[entry.decision]} {entry.reason && <bdi>{entry.reason}</bdi>}
  </div>);
  return <div className="meeting-feedback">
    {log.at(-1)}
    <details>
      <summary>记录使用情况</summary>
      {log.slice(0, -1)}
      <span>仅保存在本机，修改原稿请用「继续修改」。</span>
      <label>使用判断
        <select disabled={busy} value={decision} onChange={event => {
          setDecision(event.target.value as MeetingFeedback['decision']);
          setStatus('');
        }}>
          {Object.entries(FEEDBACK_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <label>修改原因
        <textarea value={reason} disabled={busy} maxLength={MEETING_REASON_LIMIT} aria-required={decision === 'edit'}
          placeholder={decision === 'edit' ? '请说明哪里需要修改' : '选填'} rows={2}
          onChange={event => { setReason(event.target.value); setStatus(''); }} />
      </label>
      <button type="button" disabled={busy || (decision === 'edit' && !reason.trim())} onClick={() => void save()}>
        {busy ? '正在保存…' : '保存记录'}
      </button>
      {status === 'failed' && <span role="alert">没有保存，请重试。</span>}
      {status === 'saved' && <span role="status">已记录</span>}
    </details>
  </div>;
}

type Props = { taskId: string; botId: string; online: boolean };

export function MeetingEvidence(props: Props) {
  return <EvidencePanel key={props.taskId} {...props} />;
}

function EvidencePanel({ taskId, botId, online }: Props) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<MeetingComparison>();
  const [previous, setPrevious] = useState('');
  const request = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null);
  const id = useId();

  function close() {
    request.current?.abort();
    setOpen(false);
    setData(undefined);
    setError('');
    setPrevious('');
  }
  useLayoutEffect(() => {
    if (!open) return;
    const discard = () => { if (document.hidden) close(); };
    document.addEventListener('visibilitychange', discard);
    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (events.some(event => (!event.botId || event.botId === botId) && (
          event.type === 'message.recalled' || event.type === 'bot.updated'
          || (online && event.type === 'document-access.revoked')
          || (!online && event.type === 'library.updated' && event.data.deleted)
        ))) close();
      },
      onReset: close,
      onConnection(connected) { if (!connected) close(); },
    });
    return () => {
      request.current?.abort();
      unsubscribe();
      document.removeEventListener('visibilitychange', discard);
    };
  }, [open, botId, online]);
  useLayoutEffect(() => {
    if (data || error) panel.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [data, error]);

  async function load(compareTaskId?: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpen(true);
    setError('');
    setData(undefined);
    setPrevious(compareTaskId ?? '');
    try {
      const body = await api<MeetingComparison>('/api/tasks/' + encodeURIComponent(taskId) + '/meeting-evidence',
        { compareTaskId: compareTaskId || undefined }, 'POST', controller.signal);
      if (!controller.signal.aborted) setData(body);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof ApiError ? reason.message : '无法连接本机服务，请重试。');
    }
  }

  return <div className="meeting-check">
    <button type="button" aria-controls={open ? id : undefined} aria-expanded={open}
      onClick={() => open ? close() : void load()}>{open ? '收起核对' : '核对行动项和决定'}</button>
    {!open && online && <span>若有文档，将用原账号重新读取</span>}
    {open && <section className="meeting-evidence" id={id} ref={panel} aria-label="会议原文核对">
      {error ? <div role="alert">{error} <button type="button" onClick={() => void load()}>重试</button></div>
        : !data ? <span role="status">正在核对版本和原话…</span> : <>
          {!!data.choices.length && <label>{online ? '选择对照原文' : '选择之前的会议附件'}
            <select value={previous} onChange={event => void load(event.target.value)}>
              <option value="">仅核对本次</option>
              {data.choices.map(item => <option key={item.taskId} value={item.taskId}>
                {item.title}{item.revision ? ' · v' + item.revision : ''} · {shanghaiTime(item.readAt, true)}
              </option>)}
            </select>
          </label>}
          <span>逐句匹配原文，字段是否属于同一事项请对照原话判断。</span>
          <Edition title="本次依据" review={data} previous={data.previous} />
          {data.previous && <Edition title="对照依据" review={data.previous} />}
          <Feedback taskId={taskId} history={data.feedback} />
        </>}
    </section>}
  </div>;
}
