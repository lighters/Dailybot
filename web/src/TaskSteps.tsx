import type { ReactNode } from 'react';
import type { TaskStep } from '../../src/contracts/events.js';

export function TaskSteps(props: { steps?: TaskStep[] | null }): ReactNode {
  const steps = props.steps;
  if (!steps || steps.length === 0) {
    return null;
  }

  return (
    <div className="task-steps-timeline" aria-label="工具执行步骤">
      {steps.map(step => (
        <div className={`task-step-item status-${step.status}`} key={step.toolCallId}>
          <span className="step-indicator">
            {step.status === 'running' && <span className="step-dot running" aria-label="执行中" />}
            {step.status === 'succeeded' && <span className="step-dot succeeded" aria-label="已完成">✓</span>}
            {step.status === 'failed' && <span className="step-status failed">失败</span>}
          </span>
          <span className="step-label">{step.label}</span>
        </div>
      ))}
    </div>
  );
}
