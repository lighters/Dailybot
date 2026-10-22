import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { PANEL_SECTIONS } from '../web/src/panel';
import { Header } from '../web/src/Header';
import { Sidebar } from '../web/src/Sidebar';
import { SidePanel } from '../web/src/SidePanel';
import { BotDetails } from '../web/src/BotDetails';
import { SETTINGS_SECTIONS } from '../web/src/SettingsDialog';
import { PermissionsView } from '../web/src/PermissionsSettings';

const bot: BotDefinition = {
  botId: 'main', ownerId: 'o', name: 'Daily', purpose: '你的主助手', profileVersion: 1, status: 'active', pinned: false,
  hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z',
};
const noop = () => {};
const buttons = (html: string) => html.match(/<button[^>]*>.*?<\/button>/gu) ?? [];
const text = (button: string) => button.replace(/<[^>]+>/gu, '').trim();
const rail = (extra: object = {}) => renderToStaticMarkup(createElement(Sidebar, {
  bots: [bot], activity: {}, unseen: {}, selected: 'main', open: false, showAll: false,
  status: { text: '模拟模式', tone: 'simulation' as const }, onSelect: noop, onCreate: noop, onOpenSettings: noop,
  resultsOpen: false, unreadResults: 0, onOpenResults: noop, onBotAction: async () => {},
  expanded: false, onToggleExpanded() {}, searchRef: createRef<HTMLInputElement>(), mac: true, ...extra,
}));
const page = (extra: object = {}) =>
  renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], onCancelTask: noop, ...extra }));

// Direction C (2026-10-21, after Grok Bot): the chat header carries only the assistant's identity, its name opens
// the assistant's page, and the cross-assistant 成果 lives in the rail. These rules keep the header free of
// tool buttons and every destination behind exactly one control (Design.md 入口清单).
describe('panel sections are one list', () => {
  it('has unique ids and titles, and each names the one control that opens it', () => {
    expect(new Set(PANEL_SECTIONS.map(section => section.id)).size).toBe(PANEL_SECTIONS.length);
    expect(new Set(PANEL_SECTIONS.map(section => section.title)).size).toBe(PANEL_SECTIONS.length);
    for (const section of PANEL_SECTIONS) expect(section.entry).toMatch(/^\.[a-z-]+$/u);
  });

  it('matches the 入口清单 in Design.md, so the document cannot drift from the code', () => {
    const design = readFileSync('Design.md', 'utf8');
    const inventory = design.slice(design.indexOf('## 入口清单'));
    for (const section of PANEL_SECTIONS) {
      expect(inventory).toContain(`| ${section.title} |`);
      expect(inventory).toContain(`\`${section.entry}\``);
    }
  });
});

describe('settings sections are one list', () => {
  it('matches the 设置分区 table in Design.md, in order', () => {
    const design = readFileSync('Design.md', 'utf8');
    const inventory = design.slice(design.indexOf('| 设置分区 | 用途 |'), design.indexOf('## 电脑和手机'));
    const rows = [...inventory.matchAll(/^\| ([^|]+) \| /gmu)].map(match => match[1]!.trim()).slice(1);
    expect(rows).toEqual(SETTINGS_SECTIONS.map(section => section.label));
  });

  // 权限 is the overview and the place to revoke; granting stays in 助手详情 → 能力, so it opens nothing else.
  it('keeps 权限 free of grant controls and of a second way into the assistant page', () => {
    const html = renderToStaticMarkup(createElement(PermissionsView, {
      overview: {
        bots: [{
          botId: 'main', name: 'Daily', isMain: true, web: { on: true, revision: 2 },
          connectors: [{
            connectorId: 'demo', name: 'Demo', resourceLabel: '仓库', status: 'connected', resources: ['acme/widgets'],
            titles: {}, writable: ['acme/widgets'],
          }],
          skills: { revision: 1, items: [{ skillId: 's1', name: '周报' }] },
        }],
        computer: { execution: 'ask', local: true },
      },
      busy: undefined, status: '', error: '', onRevoke: noop,
    }));
    const labels = buttons(html).map(button => text(button));
    expect(labels).toEqual(['撤销', '撤销', '撤销', '关闭']);
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('bot-heading');
  });
});

describe('header', () => {
  it('holds only the menu and the assistant identity, which opens the assistant page', () => {
    const html = renderToStaticMarkup(createElement(Header, { bot, onOpenAssistant: noop, onMenu: noop }));
    expect(buttons(html).map(button => /aria-label="([^"]+)"/u.exec(button)?.[1] ?? 'bot-heading')).toEqual(['打开 Bot 列表', 'bot-heading']);
    expect(html).toContain('class="bot-heading"');
    expect(text(buttons(html)[1]!)).toContain('Daily');
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('header-entry');
  });

  it('presses the identity only while the assistant page is open', () => {
    const open = renderToStaticMarkup(createElement(Header, { bot, section: 'assistant', onOpenAssistant: noop, onMenu: noop }));
    expect(buttons(open).filter(button => button.includes('aria-pressed="true"')).map(text)).toHaveLength(1);
    const results = renderToStaticMarkup(createElement(Header, { bot, section: 'results', onOpenAssistant: noop, onMenu: noop }));
    expect(results).not.toContain('aria-pressed="true"');
  });
});

describe('rail', () => {
  it('has one 成果 item among the global items, pressed while 成果 is open, dotted while plan results are unread', () => {
    const closed = rail();
    const items = buttons(closed).filter(button => button.includes('rail-results'));
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('aria-label="成果"');
    expect(items[0]).toContain('aria-pressed="false"');
    expect(closed).not.toContain('rail-unread');
    expect(buttons(rail({ resultsOpen: true })).find(button => button.includes('rail-results'))).toContain('aria-pressed="true"');
    const unread = rail({ unreadResults: 2 });
    expect(unread).toContain('rail-unread');
    expect(unread).toContain('aria-label="成果，2 条未查看的计划结果"');
  });
});

describe('side panel', () => {
  it('is one aside; 成果 is titled, the assistant page is its own title', () => {
    const results = renderToStaticMarkup(createElement(SidePanel, {
      section: 'results', onClose: noop, children: createElement('p', null, '内容'),
    }));
    expect(results.match(/<aside/gu)).toHaveLength(1);
    expect(results).toContain('aria-label="成果"');
    expect(results).toContain('<h2 class="panel-title">成果</h2>');
    expect(buttons(results).filter(button => button.includes('aria-label="关闭面板"'))).toHaveLength(1);
    expect(results).not.toContain('<nav');
    const assistant = renderToStaticMarkup(createElement(SidePanel, {
      section: 'assistant', onClose: noop, children: createElement('p', null, '内容'),
    }));
    expect(assistant).toContain('aria-label="助手详情"');
    expect(assistant).not.toContain('<h2');
    // Untitled, its edit and close float over the identity card instead of leaving a blank row above it.
    expect(assistant).toContain('class="side-panel untitled"');
    expect(results).toContain('class="side-panel"');
  });
});

describe('assistant page', () => {
  it('is one page in a fixed order with no tab bar: identity, 计划, 资料, 能力, 最近运行', () => {
    const html = page();
    const order = ['panel-profile', '>计划<', '>资料<', '>能力<', '>最近运行<'].map(mark => html.indexOf(mark));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('aria-label="添加计划"');
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('<aside');
    expect(html).not.toContain('aria-label="返回详情"');
    // The long lists live behind their rows, not on the page.
    expect(html).not.toContain('<h3>工作记录');
    expect(html).toContain('还没有运行记录');
  });

  it('opens a result draft in the plan editor, which returns to the page', () => {
    const html = page({ routineDraft: { name: '周会纪要', prompt: '整理成待办' } });
    expect(html).toContain('添加计划');
    expect(html).toContain('aria-label="返回详情"');
    expect(html).not.toContain('aria-label="添加计划"');
  });
});
