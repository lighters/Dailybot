import { useEffect, useMemo, useState } from 'react';
import type { Deliverable } from '../../src/contracts/deliverable';
import { api } from './api';
import { MessageContent } from './MessageContent';
import { compareResultLines } from './result-diff';
import { versionLabels } from './ResultsPanel';
import { useModal } from './modal';

type ResultDetail = { deliverable: Deliverable; versions: Deliverable[]; response: string };
type Props = { result: Deliverable; onClose: () => void; onRevise: (result: Deliverable) => void };
const MAX_VISIBLE_CHANGES = 200;

export function ResultReview({ result, onClose, onRevise }: Props) {
  const [detail, setDetail] = useState<ResultDetail>();
  const [comparisonId, setComparisonId] = useState('');
  const [before, setBefore] = useState<{ id: string; response: string }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const dialog = useModal();
  // useModal gives focus back to the opener on close.
  useEffect(() => {
    dialog.current?.focus();
  }, []);
  useEffect(() => {
    let active = true;
    setDetail(undefined);
    setBefore(undefined);
    setError('');
    void api<ResultDetail>(`/api/deliverables/${encodeURIComponent(result.id)}`).then(value => {
      if (!active) return;
      setDetail(value);
      setComparisonId(value.deliverable.previousId ?? '');
    }).catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [result.id, attempt]);
  useEffect(() => {
    let active = true;
    setBefore(undefined);
    if (comparisonId) {
      void api<ResultDetail>(`/api/deliverables/${encodeURIComponent(comparisonId)}`).then(value => {
        if (active) setBefore({ id: comparisonId, response: value.response });
      }).catch(e => { if (active) setError((e as Error).message); });
    }
    return () => { active = false; };
  }, [comparisonId, attempt]);
  const current = detail?.deliverable.id === result.id ? detail : undefined;
  const labels = versionLabels(current?.versions ?? []);
  // The dialog renders inside App, which re-renders on every streamed delta; the line comparison is quadratic.
  const changes = useMemo(() => current && before?.id === comparisonId
    ? compareResultLines(before.response, current.response).filter(line => line.kind !== 'same')
    : undefined, [current, before, comparisonId]);
  return (
    <div className="modal-backdrop result-review-backdrop">
      <section
        className="result-review"
        role="dialog"
        aria-modal="true"
        aria-labelledby="result-review-title"
        tabIndex={-1}
        ref={dialog}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
          if (event.key !== 'Tab') return;
          const items = [...(dialog.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),select:not(:disabled),a[href],summary,[tabindex="0"]',
          ) ?? [])].filter(item => item.checkVisibility());
          if (!items?.length) return;
          const first = items[0];
          const last = items[items.length - 1];
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
            event.preventDefault(); last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault(); first.focus();
          }
        }}
      >
        <header className="result-review-header">
          <div><p className="result-review-eyebrow">成果与版本</p><h2 id="result-review-title">{result.title}</h2></div>
          <button type="button" onClick={onClose} aria-label="关闭成果预览">关闭</button>
        </header>
        {error && <p role="alert">{error} <button onClick={() => setAttempt(n => n + 1)}>重试加载</button></p>}
        {!current && !error && <p role="status">正在读取成果…</p>}
        {current && (
          <>
            <div className="result-review-toolbar">
              <span>当前：第 {current.deliverable.version} 版</span>
              <label>对比版本
                <select value={comparisonId} onChange={e => { setError(''); setComparisonId(e.target.value); }}>
                  <option value="">不对比</option>
                  {current.versions.filter(v => v.id !== result.id).map(v => (
                    <option key={v.id} value={v.id}>{labels.get(v.id)}</option>
                  ))}
                </select>
              </label>
              <button onClick={() => { onRevise(current.deliverable); onClose(); }}>继续修改这一版</button>
            </div>
            {comparisonId && !before && !error && <p role="status">正在读取对比版本…</p>}
            {changes && (
              <section className="result-diff" aria-label="版本文字变化">
                <h3>文字变化</h3>
                <p>从所选版本到当前版逐行比较；这是文字差异，不代表结论已核验。</p>
                {changes.length === 0 && <p>没有文字变化。</p>}
                {changes.slice(0, MAX_VISIBLE_CHANGES).map((line, i) => (
                  <div className={`result-diff-line ${line.kind}`} key={i}>
                    <span>{line.kind === 'added' ? '新增' : '移除'}</span><pre>{line.text || '（空行）'}</pre>
                  </div>
                ))}
                {changes.length > MAX_VISIBLE_CHANGES && <p>变化较多，仅展示前 200 行；请展开下方全文核对。</p>}
              </section>
            )}
            <details open={!comparisonId} className="result-full-text">
              <summary>当前版全文 · 第 {current.deliverable.version} 版</summary>
              <MessageContent content={current.response}/>
            </details>
            {before?.id === comparisonId && (
              <details className="result-full-text">
                <summary>对比版全文</summary><MessageContent content={before.response}/>
              </details>
            )}
          </>
        )}
      </section>
    </div>
  );
}
