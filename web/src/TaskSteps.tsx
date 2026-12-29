import type { ReactNode } from 'react';
import { APP_SOURCE_CHANGED } from '../../src/contracts/app-source';
import type { TaskStep } from '../../src/contracts/events.js';
import { readEntries, readLabel, readSummary, supportsReads, type ReadEntry, type ReadTask, type RepairSource } from './app-read';
import './app-read.css';

export function stepDuration(step: TaskStep): string {
  if (step.status === 'running') return '进行中';
  if (!step.finishedAt) return '';
  const ms = Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt));
  if (ms < 100) return '不到 0.1 秒';
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} 秒`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function ReadLink({ link }: { link: NonNullable<ReadEntry['link']> }) {
  return (
    <a className="app-read-link" href={link.url} target="_blank" rel="noopener noreferrer">
      {link.label}<span aria-hidden="true">↗</span>
    </a>
  );
}

function StepRow({ step, entry, single }: { step: TaskStep; entry?: ReadEntry; single: boolean }) {
  // A tool may return an explanation instead of the file content while the tool call itself succeeds.
  const status = entry?.proof.status === 'failed' ? 'failed' : step.status;
  return (
    <div className={`task-step-item status-${status}`} data-app-read={entry?.proof.status}>
      <span className="step-indicator">
        {status === 'running' && <span className="step-dot running" aria-label="执行中" />}
        {status === 'succeeded' && <span className="step-dot succeeded" aria-label="已完成">✓</span>}
        {status === 'failed' && <span className="step-dot failed" aria-label="失败">✕</span>}
      </span>
      <span className="step-label">{entry ? readLabel(entry.proof) : step.label}</span>
      <span className="step-duration">{stepDuration(step)}</span>
      {!single && entry?.link && <ReadLink link={entry.link}/>}
    </div>
  );
}

export function TaskSteps({ steps, task, onRepair }: {
  steps?: TaskStep[] | null; task?: ReadTask; onRepair?: RepairSource;
}): ReactNode {
  const revoked = task?.status === 'failed' && task.error === APP_SOURCE_CHANGED;
  if (!steps && !revoked) return null;
  steps ??= [];
  const entries = supportsReads(task) ? readEntries(task, steps) : undefined;
  const proofs = entries?.size ? Array.from(entries.values()) : undefined;
  const repair = onRepair && supportsReads(task) && (revoked || proofs?.some(entry => entry.proof.status === 'failed'))
    ? <button type="button" className="app-read-link" onClick={() => onRepair(task.appSource, task.appSourceReceipt?.service)}>
        检查连接与授权
      </button> : null;
  const missing = entries && !proofs && task?.status === 'succeeded' && !steps.some(step => step.status === 'running')
    ? <span className="app-read-missing">未找到可核对的应用读取记录</span> : null;
  if (!steps.length) return repair ?? missing;
  const single = proofs?.length === 1;
  const failed = steps.filter(step => step.status === 'failed' || entries?.get(step.toolCallId)?.proof.status === 'failed').length;
  const running = steps.some(step => step.status === 'running');
  const completed = steps.filter(step => step.status === 'succeeded').length;
  const timeline = (
    <details className="task-steps-timeline" aria-label="工具执行步骤">
      <summary className="task-steps-summary">
        {proofs ? <span className="app-read-label">
          {task?.appSourceReceipt && <bdi>{task.appSourceReceipt.service} · </bdi>}{readSummary(proofs)}
        </span> : <span>{`查看工具步骤 · 已完成 ${completed} 项`}</span>}
        {running && <span>执行中</span>}
        {failed > 0 && !proofs?.some(entry => entry.proof.status === 'failed')
          && <span className="task-steps-failed">{failed} 步失败</span>}
      </summary>
      {steps.map(step => <StepRow key={step.toolCallId} step={step} entry={entries?.get(step.toolCallId)} single={single}/>)}
    </details>
  );
  if (!proofs) return <>{missing}{timeline}{repair}</>;
  return (
    <div className="app-read-timeline" role="group" aria-label="应用读取记录">
      {timeline}
      {single && proofs[0].link && <ReadLink link={proofs[0].link}/>}
      {repair}
    </div>
  );
}
