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
