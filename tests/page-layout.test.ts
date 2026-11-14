import { readFileSync } from 'node:fs';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BotDefinition } from '../src/contracts/domain';
import { Header } from '../web/src/Header';
import { Sidebar } from '../web/src/Sidebar';

const bot: BotDefinition = {
  botId: 'main', ownerId: 'owner', name: 'Daily', purpose: '你的主助手', profileVersion: 1,
  status: 'active', pinned: false, hidden: false, isMain: true, color: '#168a83',
  createdAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-03T00:00:00Z',
};
const noop = () => {};
const css = readFileSync('web/src/styles.css', 'utf8');

describe('approved conversation layout', () => {
  it('keeps one assistant identity and the existing menu without adding header tools', () => {
    const html = renderToStaticMarkup(createElement(Header, { bot, onOpenAssistant: noop, onMenu: noop }));
    expect(html).toContain('class="bot-heading conversation-identity"');
    expect(html.match(/<button /gu)).toHaveLength(2);
    expect(html).toContain('你的主助手');
    expect(html).toContain('aria-label="打开 Bot 列表"');
  });

  it('retains every real rail destination and its expansion control', () => {
    const html = renderToStaticMarkup(createElement(Sidebar, {
      bots: [bot], activity: {}, unseen: {}, selected: 'main', open: false, showAll: false,
      status: { text: '模拟模式', tone: 'simulation' }, onSelect: noop, onCreate: noop,
      onCreateGroup: noop, onOpenSettings: noop, resultsOpen: false, unreadResults: 0, onOpenResults: noop,
      pendingPanelOpen: false, pendingCount: 2, onOpenPending: noop, goalsOpen: false, onOpenGoals: noop,
      onBotAction: noop, expanded: false, onToggleExpanded: noop, searchRef: createRef<HTMLInputElement>(), mac: true,
    }));
    for (const name of ['新建', '待处理，2 件', '目标', '成果', '展开助手列表', '账户与设置，当前为开发模拟模式']) {
      expect(html).toContain(`aria-label="${name}"`);
    }
    const unconfigured = renderToStaticMarkup(createElement(Sidebar, {
      bots: [bot], activity: {}, unseen: {}, selected: 'main', open: false, showAll: false,
      status: { text: '未连接模型服务', tone: 'unconfigured' }, onSelect: noop, onCreate: noop,
      onCreateGroup: noop, onOpenSettings: noop, resultsOpen: false, unreadResults: 0, onOpenResults: noop,
      pendingPanelOpen: false, pendingCount: 2, onOpenPending: noop, goalsOpen: false, onOpenGoals: noop,
      onBotAction: noop, expanded: false, onToggleExpanded: noop, searchRef: createRef<HTMLInputElement>(), mac: true,
    }));
    expect(unconfigured).toContain('aria-label="账户与设置，未连接模型服务"');
  });

  it('uses a mobile drawer, with touch-sized entries and scrollable real menus', () => {
    const mobile = css.slice(css.indexOf('@media (max-width: 800px)', css.indexOf('/* The approved conversation surface')));
    expect(mobile).toMatch(/\.sidebar\s*\{[^}]*position:\s*absolute;[^}]*width:\s*280px/su);
    expect(mobile).toContain('.sidebar .rail-toggle { display: grid; }');
    expect(mobile).toContain('.chat-header .mobile-menu {display:grid;');
    expect(mobile).toContain('.workspace.has-panel>.chat-header{visibility:hidden}');
    expect(mobile).toContain('min-height: 47px');
    expect(mobile).toContain('max-height: 65dvh; overflow-y: auto;');
  });

  it('docks the original composer over Stage while preserving hidden chat history and only one titlebar', () => {
    expect(css).toMatch(/\.workspace:has\(\.page-open\)\s*>\s*\.chat-header\s*\{\s*display:\s*none/u);
    expect(css).toMatch(/\.page-open\s*>\s*\.messages\s*\{\s*visibility:\s*hidden/u);
    expect(css).toMatch(/\.composer-area\.page-dock\s*\{[^}]*position:\s*absolute/su);
    expect(css).toContain('--page-dock-clearance');
    expect(css).toContain('.app-shell:has(.page-open) .sidebar');
  });
});
