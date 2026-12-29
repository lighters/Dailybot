import { useId, useRef, useState } from 'react';
import type { IssueBlock, IssueWatch, IssueWatchStatus } from '../../src/contracts/issue-watch';
import { RESOURCE_INPUT_CHARACTERS } from '../../src/contracts/work-link';
import { api, ApiError } from './api';
import { issueSummary } from './issue-watch';
import { marketChanged } from './market-changes';
import './issue-watch.css';

export interface WatchFields {
  issueWatch?: IssueWatch;
  issueWatchStatus?: IssueWatchStatus;
  issueBlock?: IssueBlock;
}

type Saved = WatchFields & { id: string; revision?: number; paused: boolean };

/** A manual check reads Gitee, never advances the schedule and never queues a model run. */
export function IssueCheck({ botId, plan, disabled, onChecked }: {
  botId: string; plan: Saved; disabled: boolean; onChecked: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [warning, setWarning] = useState('');
  const [latest, setLatest] = useState<IssueWatchStatus>();
  if (!plan.issueWatch) return null;
  const status = latest && (!plan.issueWatchStatus || latest.checkedAt > plan.issueWatchStatus.checkedAt)
    ? latest : plan.issueWatchStatus;
  async function check() {
    if (checking || disabled || plan.paused) return;
    setChecking(true);
    setWarning('');
    try {
      const saved = await api<Saved>(`/api/bots/${botId}/routines/${plan.id}/issue-watch/check`, {
        expectedRevision: plan.revision ?? 1,
      });
      setLatest(saved.issueWatchStatus);
      onChecked();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) marketChanged('source');
      setWarning((error as Error).message);
    } finally {
      setChecking(false);
    }
  }
  return (
    <div className="issue-check" role="group" aria-label="Gitee 核对结果">
      <div className="issue-check-row">
        <strong role="status">{issueSummary(plan.issueWatch, status)}</strong>
        {!plan.paused && <button type="button" disabled={checking || disabled} onClick={() => void check()}>
          {checking ? '核对中…' : '立即核对'}
        </button>}
      </div>
      {plan.paused ? <span>{plan.issueBlock ? '请先检查授权并试读，再确认恢复计划。' : '恢复计划后可以核对状态。'}</span> : <span>
        {!status ? '首次核对只记录状态。' : status.state !== status.baseline ? '自动运行成功后才更新比较起点。' : ''}
        立即核对不调用模型，不改变下次核对时间。
      </span>}
      {warning && <p role="alert">{warning}</p>}
    </div>
  );
}

export function IssueWatchField({ input, number, suggested, repo, disabled, onInput, saved, botId, onChecked }: {
  input?: string; number?: string; suggested?: string; repo: string; disabled: boolean;
  onInput: (input?: string) => void; saved?: Saved; botId: string; onChecked: () => void;
}) {
  const help = useId();
  const numberField = useRef<HTMLInputElement>(null);
  const enabled = input !== undefined;
  const valid = !!number;
  return (
    <div className="issue-watch-field">
      <label className="routine-option">
        <input disabled={disabled} type="checkbox" checked={enabled}
          onChange={e => onInput(e.target.checked ? suggested ?? '' : undefined)} />
        <span>只在 Gitee Issue 状态改变时运行
          <small>首次核对只记下状态。之后状态没变就跳过，不调用模型。仅新增评论不会触发。</small>
        </span>
      </label>
      {enabled && <>
        <label>
          Issue 编号或链接
          <input ref={numberField} disabled={disabled} value={input} autoComplete="off" spellCheck={false}
            aria-describedby={help} aria-invalid={input.length > 0 && !valid} required
            placeholder="例如 I8ABC" maxLength={RESOURCE_INPUT_CHARACTERS}
            onChange={e => onInput(e.target.value)} />
        </label>
        <p id={help} role="status" className={input && !valid ? 'panel-row-warning' : undefined}>
          {valid ? <>核对 <bdi>{repo} {'#'}{number}</bdi>。</>
            : <>请填写大写 I 开头的编号，或粘贴 <bdi>{repo}</bdi> 的 Issue 链接。</>}
          若要换仓库或只运行一次，请先取消勾选。
        </p>
        {suggested && valid && suggested !== number && (
          <div>
            <p role="status" className="panel-row-warning">任务里提到了 {'#'}{suggested}。状态核对以此处的 {'#'}{number} 为准。</p>
            <button className="issue-use-prompt" type="button" disabled={disabled} onClick={() => {
              onInput(suggested);
              numberField.current?.focus();
            }}>改用任务里的 {'#'}{suggested}</button>
          </div>
        )}
        {saved?.issueWatch && valid && saved.issueWatch.number === number &&
          <IssueCheck key={saved.id + ':' + number} botId={botId} plan={saved} disabled={disabled} onChecked={onChecked} />}
      </>}
    </div>
  );
}
