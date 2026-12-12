import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain';
import { BotDetails, RoutineEntry, RoutineRuns } from '../web/src/BotDetails';
import { TaskPanel } from '../web/src/TaskPanel';
import { fileKind, groupByRecency } from '../web/src/LibraryPanel';

const bot: BotDefinition = {
  botId: 'weekly', ownerId: 'owner', name: '周报助手', purpose: '把会议纪要整理成周报', profileVersion: 1, status: 'active',
  pinned: false, hidden: false, isMain: false, color: '#3b6fe0', createdAt: '2026-10-19T00:00:00Z', updatedAt: '2026-10-19T00:00:00Z',
};
const routine = {
  id: 'r1', name: '整理周报', prompt: '整理本周纪要', paused: false, revision: 1, scheduleLabel: '每周五 16:00',
  nextRunAt: '2026-10-24T08:00:00Z',
};

describe('side panel', () => {
  it('ends the assistant page with 最近运行 and offers no share or settings action, which live elsewhere', () => {
    const html = renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], onCancelTask() {} }));
    expect(html).not.toContain('分享');
    // The assistant's settings live in its editor; the full work log sits behind 最近运行 (Design.md 入口清单).
    expect(html).not.toContain('助手设置');
    expect(html).toContain('最近运行');
    expect(html.lastIndexOf('>最近运行<')).toBeGreaterThan(html.lastIndexOf('>能力<'));
  });

  it('describes the public web permission on its own switch and keeps the capability list a separate destination', () => {
    const html = renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], onCancelTask() {} }));
    const control = html.match(/<button\b[^>]*aria-label="允许读取公开网页"[^>]*>/u)?.[0];
    const description = control?.match(/aria-describedby="([^"]+)"/u)?.[1];
    expect(description).toBeTruthy();
    expect(html).toContain(`<small id="${description}">搜索网页、打开消息里的链接</small>`);
    expect(html.match(/>可用能力</gu)).toHaveLength(1);
  });

  it('shows each routine as a row with a switch that pauses or resumes it', () => {
    const running = renderToStaticMarkup(createElement(RoutineEntry, {
      routine, disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
    }));
    expect(running).toContain('每周五 16:00');
    const activeSwitch = running.match(/<button\b[^>]*role="switch"[^>]*>/u)?.[0];
    expect(activeSwitch).toContain('aria-checked="true"');
    expect(activeSwitch).toContain('aria-label="暂停 整理周报"');
    const paused = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...routine, paused: true }, disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
    }));
    const pausedSwitch = paused.match(/<button\b[^>]*role="switch"[^>]*>/u)?.[0];
    expect(pausedSwitch).toContain('aria-checked="false"');
    expect(pausedSwitch).toContain('aria-label="恢复 整理周报"');
    expect(paused).toContain('已暂停');
  });

  it('opens a draft from a result in the routine editor instead of the page', () => {
    const draft = { name: '周会纪要', prompt: '整理成待办' };
    const html = renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], onCancelTask() {}, routineDraft: draft }));
    expect(html).toContain('添加计划');
    expect(html).toContain('aria-label="返回详情"');
    expect(html).not.toContain('aria-label="添加计划"');
  });
});

describe('app sources in run history', () => {
  const task: TaskRecord = {
    taskId: 'run1', runId: 'run1', botId: bot.botId, revision: 1, prompt: routine.prompt, botSnapshot: bot,
    status: 'succeeded', phase: '完成', history: [], maxRequests: 10, delayMs: 0, createdAt: bot.createdAt, updatedAt: bot.createdAt,
    origin: 'routine', routineExecution: { routineId: routine.id, routineName: routine.name, scheduledAt: bot.createdAt, revision: 1 },
    appSource: { connectorId: 'gitee', resource: 'acme/widgets', revision: 1 },
    appSourceReceipt: { service: 'Gitee', title: '原项目 <A>' },
  };
  const row = (lastTask: TaskRecord, revision: number, number?: string) => renderToStaticMarkup(createElement(RoutineEntry, {
    routine: {
      ...routine, lastTaskId: lastTask.taskId, appSource: { ...task.appSource!, revision }, appSourceReceipt: task.appSourceReceipt,
      ...(number && { issueWatch: { number } }),
    },
    lastTask, disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
  }));
  const panels = (tasks: TaskRecord[]) => [
    renderToStaticMarkup(createElement(BotDetails, { bot, tasks, onCancelTask() {} })),
    renderToStaticMarkup(createElement(TaskPanel, { tasks, onCancel() {} })),
    renderToStaticMarkup(createElement(RoutineRuns, { routineId: routine.id, tasks })),
  ];

  it('keeps the saved title in each view, falls back for legacy runs and hides recalled sources', () => {
    for (const html of panels([task])) {
      expect(html).toContain('<bdi>Gitee · 原项目 &lt;A&gt;</bdi>');
      expect(html).not.toContain('acme/widgets');
    }
    for (const html of panels([{ ...task, appSourceReceipt: undefined }])) expect(html).toContain('acme/widgets');
    for (const html of panels([{ ...task, messageRecalledAt: bot.updatedAt }])) {
      expect(html).not.toContain('原项目');
      expect(html).not.toContain('acme/widgets');
    }
  });

  it('distinguishes an older account or an unrestricted run without duplicating an unchanged scope', () => {
    expect(row(task, 1).match(/原项目/gu)).toHaveLength(1);
    expect(row(task, 2)).toContain('原连接只读');
    expect(row({ ...task, appSource: undefined, appSourceReceipt: undefined }, 2)).toContain('当时未限定应用资料');
  });

  it('keeps the original Issue and transition when the same repository now follows another Issue', () => {
    const change = { number: 'I123', from: 'open', to: 'closed' } as const;
    const saved = { ...task, routineExecution: { ...task.routineExecution!, issueChange: change } };
    const next = row(saved, 1, 'I456');
    expect(next).toContain('#I456 · 等待首次核对');
    expect(next).toMatch(/上次结果：.*#I123 · 待处理 → 已关闭/u);
    expect(next.match(/原项目/gu)).toHaveLength(1);
    expect(row({ ...saved, status: 'running' }, 1, 'I456')).toContain('#I123');
    for (const html of panels([saved])) expect(html.match(/#I123 · 待处理 → 已关闭/gu)).toHaveLength(1);
    const recalled = { ...saved, messageRecalledAt: bot.updatedAt };
    for (const html of [row(recalled, 1, 'I456'), ...panels([recalled])]) expect(html).not.toContain('#I123');
  });

  it('identifies manual runs without suggesting any Issue was checked', () => {
    const manual = { ...task, routineExecution: { ...task.routineExecution!, manual: true as const } };
    const next = row(manual, 1, 'I456');
    expect(next).toMatch(/上次结果：.*手动运行/u);
    expect(next.match(/#I456/gu)).toHaveLength(1);
    for (const html of panels([manual])) {
      expect(html.match(/手动运行/gu)).toHaveLength(1);
      expect(html).not.toContain('#I456');
    }
  });
});

describe('library by recency', () => {
  const NOW = new Date('2026-10-19T10:00:00Z');
  const note = (id: string, createdAt: string, extra: object = {}) => ({ id, title: id, content: '', createdAt, ...extra });
  it('groups notes into today, this week and older, newest first, by their last change', () => {
    const groups = groupByRecency([
      note('old', '2026-10-01T02:00:00Z'),
      note('edited', '2026-09-01T02:00:00Z', { updatedAt: '2026-10-19T01:00:00Z' }),
      note('monday', '2026-10-13T02:00:00Z'),
      note('today', '2026-10-19T09:00:00Z'),
    ], NOW);
    expect(groups.map(group => [group.label, group.entries.map(entry => entry.id)])).toEqual([
      ['今天', ['today', 'edited']],
      ['本周', ['monday']],
      ['更早', ['old']],
    ]);
  });
  it('labels each row with its file type', () => {
    expect(fileKind(note('a', '2026-10-19T09:00:00Z', { document: { kind: 'pdf', characters: 10, truncated: false } }))).toBe('PDF');
    expect(fileKind(note('b', '2026-10-19T09:00:00Z', { fileName: '纪要.md' }))).toBe('MD');
    expect(fileKind(note('c', '2026-10-19T09:00:00Z'))).toBe('笔记');
  });
});
