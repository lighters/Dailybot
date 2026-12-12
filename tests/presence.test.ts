import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement, createRef, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotActivity, BotDefinition } from '../src/contracts/domain';
import { Header } from '../web/src/Header';
import { tipPosition } from '../web/src/PresenceTip';
import { Sidebar } from '../web/src/Sidebar';

// Direction C step 2 (2026-10-21, after Grok Bot): an assistant at work shows it through its avatar, a ring that
// breathes in the header and the rail; hovering tells the current step. Nothing stands above the input any more.
const NOW = new Date('2026-10-21T10:00:12+08:00');
const since = '2026-10-21T10:00:00+08:00';
const noop = () => {};

function bot(botId: string, name: string, isMain = false): BotDefinition {
  return {
    botId, ownerId: 'o', name, purpose: `${name}的职责`, profileVersion: 1, status: 'active', pinned: false, hidden: false,
    isMain, color: '#168a83', createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z',
  };
}
const daily = bot('main', 'Daily', true);
const working: BotActivity = {
  running: 2, lastFailed: false,
  current: { taskId: 't1', status: 'running', prompt: '生成晨报', createdAt: since, step: '生成晨报' },
};
const waiting: BotActivity = {
  running: 1, lastFailed: false, current: { taskId: 't2', status: 'queued', prompt: '汇总进展', createdAt: since },
};
const failed: BotActivity = { running: 0, lastFailed: true };

const header = (activity?: BotActivity) =>
  renderToStaticMarkup(createElement(Header, { bot: daily, activity, now: NOW, onOpenAssistant: noop, onMenu: noop }));
const rail = (
  bots: BotDefinition[],
  activity: Record<string, BotActivity>,
  extra: Partial<ComponentProps<typeof Sidebar>> = {},
) => renderToStaticMarkup(createElement(Sidebar, {
  bots, activity, unseen: {}, selected: 'main', open: false, showAll: false, now: NOW,
  status: { text: '模拟模式', tone: 'simulation' as const }, onSelect: noop, onCreate: noop, onOpenSettings: noop,
  resultsOpen: false, unreadResults: 0, onOpenResults: noop, onBotAction: async () => {},
  pendingPanelOpen: false, pendingCount: 0, onOpenPending: noop, goalsOpen: false, onOpenGoals: noop,
  expanded: false, onToggleExpanded() {}, onCreateGroup() {}, searchRef: createRef<HTMLInputElement>(), mac: true,
  ...extra,
}));

describe('header presence', () => {
  it('rings the avatar and tells the step while the assistant works', () => {
    const html = header(working);
    expect(html).toContain('class="avatar running"');
    expect(html).toContain('role="status"');
    expect(html).toContain('Daily 正在生成晨报');
    expect(html).toContain('已用 12 秒');
    expect(html).toContain('另有 1 项任务');
  });

  it('shows nothing extra while the assistant is idle', () => {
    const html = header(failed);
    expect(html).toContain('class="avatar"');
    expect(html).not.toContain('running');
    expect(html).not.toContain('role="status"');
  });
});

describe('rail presence', () => {
  const bots = [daily, bot('research', '研究助手'), bot('weekly', '周报助手'), bot('meeting', '会议助手')];
  const activity = { main: working, research: working, weekly: waiting, meeting: failed };

  it('rings working avatars, dashes waiting ones, and keeps the failed dot for idle assistants only', () => {
    const html = rail(bots, activity);
    expect(html.match(/class="avatar running"/g)).toHaveLength(2);
    expect(html.match(/class="avatar queued"/g)).toHaveLength(1);
    expect(html.match(/bot-status failed/g)).toHaveLength(1);
    expect(html).not.toContain('bot-status running');
  });

  it('puts the work into the accessible name and no longer relies on native titles', () => {
    const html = rail(bots, activity);
    expect(html).toContain('aria-label="打开 研究助手 正在生成晨报');
    expect(html).toContain('aria-label="打开 周报助手 排队中');
    expect(html).toContain('aria-label="打开 会议助手，上次任务失败，专业助手，会议助手的职责"');
    expect(html).not.toMatch(/class="bot-item[^"]*"[^>]* title=/u);
  });
});

describe('roster responsibility', () => {
  it('shows the current action before a past failure and names all work and attention counts', () => {
    const html = rail([daily], { main: { ...working, lastFailed: true } }, {
      expanded: true, unseen: { main: 3 }, pendingItems: [
        { botId: 'main' }, { botId: 'main' }, { botId: 'main', groupId: 'group' },
      ],
    });
    expect(html).toContain('class="bot-item-status">正在生成晨报</span>');
    expect(html).toContain('2 件待处理 · 3 条未读结果');
    expect(html).toContain('主助手，Daily的职责，2 项任务，2 件待处理，3 条未查看的计划结果');
    expect(html).not.toContain('上次任务失败');
    expect(html).not.toContain('bot-status failed');
    expect(html.match(/aria-label="插件市场"/g)).toHaveLength(1);
    expect(html.match(/<button/g)).toHaveLength(8);
  });

  it('keeps an idle failure and unread results visible together, without inventing a blocked state', () => {
    const html = rail([daily], { main: failed }, { expanded: true, unseen: { main: 2 } });
    expect(html).toContain('class="bot-item-status failed">上次任务失败</span>');
    expect(html).toContain('class="bot-item-attention">2 条未读结果</span>');
    expect(html).toContain('，2 条未查看的计划结果');
    expect(html).not.toContain('阻塞');
  });

  it('shows queued work and user decisions separately and uses role as the idle fallback', () => {
    const html = rail([daily, bot('weekly', '周报助手')], { main: waiting }, {
      pendingItems: [{ botId: 'weekly' }],
    });
    expect(html).toContain('class="bot-item-status">排队中</span>');
    expect(html).toContain('class="bot-item-status">等你处理</span>');
    expect(html).toContain('打开 周报助手，等你处理，专业助手，周报助手的职责，1 件待处理');
    const idle = rail([daily], {});
    expect(idle).toContain('class="bot-item-status">主助手</span>');
    expect(idle).not.toContain('已完成');
  });

  it.each([1, 10, 30])('preserves %i identities and unique same-name labels without adding controls', count => {
    const bots = Array.from({ length: count }, (_, index) => bot(`b${index}`, '同名助手', index === 0));
    const html = rail(bots, {});
    expect(html.match(/data-bot-id=/g)).toHaveLength(count);
    expect(html.match(/aria-current="page"/g)).toBeNull();
    if (count > 1) expect(html).toContain(`打开 同名助手 · ${count}，专业助手，同名助手的职责`);
  });
});

describe('presence tip', () => {
  it('sits under a header anchor and beside a rail anchor', () => {
    const anchor = { top: 30, bottom: 50, left: 100, right: 140, height: 20 };
    expect(tipPosition(anchor, 'below')).toEqual({ top: 54, left: 106 });
    expect(tipPosition(anchor, 'right')).toEqual({ top: 40, left: 150 });
  });
});

describe('presence styles', () => {
  const css = readFileSync('web/src/styles.css', 'utf8');

  it('animates the ring only while running and keeps it still under reduced motion', () => {
    expect(css).toMatch(/\.avatar\.running::after\{[^}]*animation:breathe/u);
    expect(css).toMatch(/\.avatar\.queued::after\{[^}]*dashed/u);
    expect(css).toMatch(/@media\(prefers-reduced-motion:reduce\)\{\.avatar\.running::after\{animation:none\}\}/u);
  });

  it('has no status band left, in the stylesheet or as a component', () => {
    expect(css).not.toContain('status-band');
    expect(existsSync('web/src/StatusBand.tsx')).toBe(false);
  });
});
