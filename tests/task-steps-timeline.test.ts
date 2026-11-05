import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskStep } from '../src/contracts/events';
import { stepDuration, TaskSteps } from '../web/src/TaskSteps';

function step(id: string, patch: Partial<TaskStep> = {}): TaskStep {
  return {
    taskId: 'task', toolCallId: id, toolName: 'library_search', label: `步骤 ${id}`, status: 'succeeded',
    startedAt: '2026-10-17T09:00:00Z', finishedAt: '2026-10-17T09:00:02Z', ...patch,
  };
}

function render(steps: TaskStep[]): string {
  return renderToStaticMarkup(createElement(TaskSteps, { steps }));
}

describe('task step durations', () => {
  it('formats elapsed time for finished steps and marks running ones', () => {
    expect(stepDuration(step('a', { finishedAt: '2026-10-17T09:00:00.400Z' }))).toBe('0.4 秒');
    expect(stepDuration(step('a', { finishedAt: '2026-10-17T09:00:00.030Z' }))).toBe('不到 0.1 秒');
    expect(stepDuration(step('a', { finishedAt: '2026-10-17T09:00:12Z' }))).toBe('12 秒');
    expect(stepDuration(step('a', { finishedAt: '2026-10-17T09:02:05Z' }))).toBe('2 分 5 秒');
    expect(stepDuration(step('a', { status: 'running', finishedAt: undefined }))).toBe('进行中');
    expect(stepDuration(step('a', { finishedAt: undefined }))).toBe('');
  });
});

describe('task step timeline', () => {
  it('collapses finished steps into one completed-count summary', () => {
    const html = render([step('a'), step('b'), step('c', { label: '读取网页' })]);
    expect(html).toMatch(/<details class="task-steps-timeline"(?! open)/);
    expect(html).toContain('查看工具步骤');
    expect(html).toContain('已完成 3 项');
    expect(html).toContain('2 秒');
  });

  it('keeps progress and failure in a collapsed summary until the user opens it', () => {
    expect(render([step('a'), step('b', { status: 'running', finishedAt: undefined })])).not.toMatch(/<details[^>]* open=""/);
    const failed = render([step('a'), step('b', { status: 'failed' })]);
    expect(failed).not.toMatch(/<details[^>]* open=""/);
    expect(failed).toContain('1 步失败');
  });

  it('uses the same disclosure for one step', () => {
    const html = render([step('a', { label: '管理计划' })]);
    expect(html).toContain('<details');
    expect(html).toContain('管理计划');
  });
});
