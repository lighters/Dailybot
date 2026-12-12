import { useEffect, useState } from 'react';
import type { DeliveryComparison, DeliveryEdition } from '../../src/contracts/deliverable';
import { pageNotices, pageVersionLabel } from '../../src/contracts/page-facts';
import type { PageDetail } from '../../src/contracts/pages';
import { api } from './api';
import { ResultChanges } from './ResultChanges';
import { shanghaiTime } from './shanghai-time';

export type Edition = DeliveryEdition & { taskId: string };
type PeriodProps = {
  botId: string;
  current: Edition;
  comparison: DeliveryComparison;
  open: (target: Edition) => void;
  onRetry?: () => void;
};

export async function readDelivery(botId: string, target: Edition): Promise<PageDetail> {
  const detail = await api<PageDetail>(`/api/pages/${encodeURIComponent(target.id)}`);
  const page = detail.deliverable;
  if (page.botId !== botId || page.groupId || page.taskId !== target.taskId || page.id !== target.id
    || page.rootId !== target.rootId || page.version !== target.version || page.excluded || (!page.page && page.excluded !== false)) {
    throw new Error('交付记录已变化');
  }
  return detail;
}

export function PeriodChanges({ botId, current, comparison, open, onRetry }: PeriodProps) {
  const [attempt, setAttempt] = useState(0);
  const [pair, setPair] = useState<[PageDetail, PageDetail]>();
  const [failed, setFailed] = useState(false);
  const { previous, startedAt } = comparison;
  // A progress refresh creates new objects for the same immutable editions. Only fetch again on explicit retry or remount.
  useEffect(() => {
    let active = true;
    setFailed(false);
    void Promise.all([readDelivery(botId, previous), readDelivery(botId, current)]).then(value => {
      if (active) setPair(value);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [botId, previous.id, current.id, attempt]);

  const source = (which: string, target: Edition, time: string, detail: PageDetail) => {
    const notices = pageNotices(detail);
    return (
      <button type="button" className="goal-compare-source" onClick={() => open(target)}>
        <span>{which} · {shanghaiTime(time, true)} · {pageVersionLabel(target.version)}</span>
        <strong>{target.title}</strong>
        {notices.length > 0 && <small>{notices.join(' · ')}</small>}
      </button>
    );
  };

  return (
    <section className="goal-comparison" aria-label="交付对比">
      <h4>{comparison.routineName}</h4>
      <p>按计划运行时间排序，跳过没有交付的运行。点击标题可读原文。</p>
      {failed ? (
        <div className="goal-delivery-error" role="alert">
          这次没能读到两份原文。
          <button type="button" onClick={onRetry ?? (() => setAttempt(value => value + 1))}>重试对比</button>
        </div>
      ) : !pair ? <p role="status">正在读取两期交付…</p> : (
        <>
          {source('上期', previous, previous.startedAt, pair[0])}
          {source('本期', current, startedAt, pair[1])}
          <ResultChanges before={pair[0].content} after={pair[1].content} periods />
        </>
      )}
    </section>
  );
}
