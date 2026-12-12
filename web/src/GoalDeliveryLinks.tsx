import { useEffect, useRef, useState } from 'react';
import type { GoalComparison, GoalDelivery, GoalProgressRun } from '../../src/contracts/goals';
import { pageNotices, pageVersionLabel } from '../../src/contracts/page-facts';
import type { PageDetail } from '../../src/contracts/pages';
import { api } from './api';
import { Icon } from './icons';
import { ResultChanges } from './ResultChanges';
import { shanghaiTime } from './shanghai-time';

type Edition = GoalDelivery & { taskId: string };
export type GoalBookmark = { goalId: string; row: string; compareWith?: string };
export type OpenGoalPage = (detail: PageDetail, bookmark: GoalBookmark) => void;
type Request = { row: string; target: Edition; compareWith?: string; open?: OpenGoalPage };

export async function readGoalDelivery(botId: string, target: Edition): Promise<PageDetail> {
  const detail = await api<PageDetail>(`/api/pages/${encodeURIComponent(target.id)}`);
  const page = detail.deliverable;
  if (page.botId !== botId || page.groupId || page.taskId !== target.taskId || page.id !== target.id
    || page.rootId !== target.rootId || page.version !== target.version || page.excluded || (!page.page && page.excluded !== false)) {
    throw new Error('交付记录已变化');
  }
  return detail;
}

// Only the newest request can leave this goal. Closing it or losing access to the selected row invalidates the read.
export function useDeliveryReader(goalId: string, botId: string, runs: GoalProgressRun[] | undefined, onOpen?: OpenGoalPage) {
  const [request, setRequest] = useState<Request>();
  const [failed, setFailed] = useState<Request>();
  const row = runs?.find(run => run.taskId === request?.row);
  const available = Boolean(request && request.open === onOpen && row?.deliverable
    && (row.deliverable.id === request.target.id || row.comparison?.previous.id === request.target.id));
  useEffect(() => {
    if (!request) return;
    if (!available) { setRequest(undefined); return; }
    let active = true;
    setFailed(undefined);
    void readGoalDelivery(botId, request.target).then(detail => {
      if (active) onOpen?.(detail, { goalId, row: request.row, compareWith: request.compareWith });
    }).catch(() => {
      if (active) setFailed(request);
    }).finally(() => {
      if (active) setRequest(undefined);
    });
    return () => { active = false; };
  }, [goalId, botId, request, available, onOpen]);
  return { request, failed, open: (value: Request) => setRequest({ ...value, open: onOpen }) };
}

type LinkProps = {
  botId: string;
  current: Edition;
  comparison?: GoalComparison;
  reader: ReturnType<typeof useDeliveryReader>;
  restore?: GoalBookmark;
};

export function GoalDeliveryLinks({ botId, current, comparison, reader, restore }: LinkProps) {
  const [expanded, setExpanded] = useState(Boolean(comparison && restore?.compareWith === comparison.previous.id));
  const link = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!restore) return;
    link.current?.focus({ preventScroll: true });
    link.current?.scrollIntoView({ block: 'center' });
  }, [restore]);
  const open = (target: Edition) => reader.open({
    row: current.taskId, target, compareWith: expanded ? comparison?.previous.id : undefined,
  });
  const busy = reader.request?.row === current.taskId;
  const failure = reader.failed?.row === current.taskId
    && [current.id, comparison?.previous.id].includes(reader.failed.target.id) ? reader.failed : undefined;
  const title = `${current.title} · ${pageVersionLabel(current.version)}`;
  return (
    <div className="goal-delivery">
      <div className="goal-delivery-actions">
        <button type="button" className="goal-delivery-link" ref={link} onClick={() => open(current)} aria-label={`打开成果 ${title}`}>
          <Icon name="file" /><span>{title}</span>
        </button>
        {comparison && (
          <button type="button" className="goal-compare-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起对比' : '对比上期'}
          </button>
        )}
      </div>
      {busy && <small role="status">正在打开交付…</small>}
      {failure && (
        <div className="goal-delivery-error" role="alert">
          无法打开这份成果，请检查它是否仍可查看。
          <button type="button" onClick={() => reader.open(failure)}>重试打开</button>
        </div>
      )}
      {expanded && comparison && (
        <PeriodChanges botId={botId} current={current} comparison={comparison} open={open} />
      )}
    </div>
  );
}

type PeriodProps = Omit<LinkProps, 'reader' | 'comparison'> & { comparison: GoalComparison; open: (target: Edition) => void };

function PeriodChanges({ botId, current, comparison, open }: PeriodProps) {
  const [attempt, setAttempt] = useState(0);
  const [pair, setPair] = useState<[PageDetail, PageDetail]>();
  const [failed, setFailed] = useState(false);
  const { previous, startedAt } = comparison;
  // A progress refresh creates new objects for the same immutable editions. Only fetch again on explicit retry or remount.
  useEffect(() => {
    let active = true;
    setFailed(false);
    void Promise.all([readGoalDelivery(botId, previous), readGoalDelivery(botId, current)]).then(value => {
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
          <button type="button" onClick={() => setAttempt(value => value + 1)}>重试对比</button>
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
