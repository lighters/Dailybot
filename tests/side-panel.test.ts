import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { BotDetails, RoutineEntry } from '../web/src/BotDetails';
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
  it('ends 详情 with the work log and offers no share or settings action, which live elsewhere', () => {
    const html = renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], section: 'assistant', onCancelTask() {} }));
    expect(html).not.toContain('分享');
    // The assistant's settings live in its editor; the work log is the last card of 详情 (Design.md 入口清单).
    expect(html).not.toContain('助手设置');
    expect(html).toContain('工作记录');
    expect(html.lastIndexOf('panel-work-log')).toBeGreaterThan(html.lastIndexOf('<h3>能力</h3>'));
  });

  it('shows each routine as a row with a switch that pauses or resumes it', () => {
    const running = renderToStaticMarkup(createElement(RoutineEntry, { routine, disabled: false, onToggle() {}, onEdit() {} }));
    expect(running).toContain('每周五 16:00');
    expect(running).toMatch(/role="switch" aria-checked="true" aria-label="暂停 整理周报"/u);
    const paused = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...routine, paused: true }, disabled: false, onToggle() {}, onEdit() {},
    }));
    expect(paused).toMatch(/aria-checked="false" aria-label="恢复 整理周报"/u);
    expect(paused).toContain('已暂停');
  });

  it('opens a draft from a result in the routine editor instead of the plan list', () => {
    const draft = { name: '周会纪要', prompt: '整理成待办' };
    const html = renderToStaticMarkup(createElement(BotDetails, {
      bot, tasks: [], section: 'plans', onCancelTask() {}, routineDraft: draft,
    }));
    expect(html).toContain('添加例行任务');
    expect(html).toContain('aria-label="返回计划"');
    expect(html).not.toContain('aria-label="添加例行任务"');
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
