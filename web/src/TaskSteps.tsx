import type { ReactNode } from 'react';
import type { TaskStep } from '../../src/contracts/events.js';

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

function StepRow({ step }: { step: TaskStep }) {
  return (
    <div className={`task-step-item status-${step.status}`}>
      <span className="step-indicator">
        {step.status === 'running' && <span className="step-dot running" aria-label="执行中" />}
        {step.status === 'succeeded' && <span className="step-dot succeeded" aria-label="已完成">✓</span>}
        {step.status === 'failed' && <span className="step-dot failed" aria-label="失败">✕</span>}
      </span>
      <span className="step-label">{step.label}</span>
      <span className="step-duration">{stepDuration(step)}</span>
    </div>
  );
}

export function TaskSteps(props: { steps?: TaskStep[] | null }): ReactNode {
  const steps = props.steps;
  if (!steps || steps.length === 0) return null;
  if (steps.length === 1) {
    return (
      <div className="task-steps-timeline" aria-label="工具执行步骤">
        <StepRow step={steps[0]} />
      </div>
    );
  }

  const failed = steps.filter(step => step.status === 'failed').length;
  const running = steps.some(step => step.status === 'running');
  const last = steps[steps.length - 1];
  return (
    <details className="task-steps-timeline" open={running || failed > 0} aria-label="工具执行步骤">
      <summary className="task-steps-summary">
        <span>{steps.length} 个步骤</span>
        {failed > 0 && <span className="task-steps-failed">{failed} 步失败</span>}
        <span className="task-steps-last">最后：{last.label}</span>
      </summary>
      {steps.map(step => <StepRow key={step.toolCallId} step={step} />)}
    </details>
  );
}
