import { useEffect, useRef, useState } from 'react';
import type { DeliveryComparison } from '../../src/contracts/deliverable';
import type { GoalProgressRun } from '../../src/contracts/goals';
import { pageVersionLabel } from '../../src/contracts/page-facts';
import type { PageDetail } from '../../src/contracts/pages';
import { PeriodChanges, readDelivery, type Edition } from './PeriodChanges';
import { Icon } from './icons';

export type GoalBookmark = { goalId: string; row?: string; compareWith?: string };
export type OpenGoalPage = (detail: PageDetail, bookmark: GoalBookmark) => void;
type Request = { row: string; target: Edition; compareWith?: string; open?: OpenGoalPage };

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
    void readDelivery(botId, request.target).then(detail => {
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
  comparison?: DeliveryComparison;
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
