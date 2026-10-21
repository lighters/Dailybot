import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { PANEL_SECTIONS, SECONDARY_ENTRIES } from '../web/src/panel';
import { Header } from '../web/src/Header';
import { SidePanel } from '../web/src/SidePanel';
import { BotDetails } from '../web/src/BotDetails';

const bot: BotDefinition = {
  botId: 'main', ownerId: 'o', name: 'Daily', purpose: '你的主助手', profileVersion: 1, status: 'active', pinned: false,
  hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z',
};
const noop = () => {};
const buttons = (html: string) => html.match(/<button[^>]*>.*?<\/button>/gu) ?? [];
const text = (button: string) => button.replace(/<[^>]+>/gu, '').trim();

// Issue #4 step 1 shipped a header whose four text entries opened two different drawers, kept the old
// details icon beside them, and whose labels did not match the tabs they opened. These rules make that
// shape impossible: one list of sections, one panel, one entry per section, names that match.
describe('panel sections are one list', () => {
  it('has unique ids and labels, and every title contains its entry label', () => {
    const ids = PANEL_SECTIONS.map(section => section.id);
    const labels = PANEL_SECTIONS.map(section => section.label);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(labels).size).toBe(labels.length);
    for (const section of PANEL_SECTIONS) expect(section.title).toContain(section.label);
  });

  it('matches the 入口清单 in Design.md, so the document cannot drift from the code', () => {
    const design = readFileSync('Design.md', 'utf8');
    const inventory = design.slice(design.indexOf('## 入口清单'));
    for (const section of PANEL_SECTIONS) expect(inventory).toContain(`| ${section.label} |`);
    for (const entry of SECONDARY_ENTRIES) expect(inventory).toContain(entry.control);
  });
});

describe('header', () => {
  it('shows exactly the section entries, in order, and nothing else that opens a panel', () => {
    const html = renderToStaticMarkup(createElement(Header, { bot, onSelect: noop, onMenu: noop }));
    const entries = buttons(html).filter(button => button.includes('class="header-entry'));
    expect(entries.map(text)).toEqual(PANEL_SECTIONS.map(section => section.label));
    const others = buttons(html).filter(button => !button.includes('class="header-entry'));
    expect(others.map(button => /aria-label="([^"]+)"/u.exec(button)?.[1] ?? 'bot-heading')).toEqual(['打开 Bot 列表', 'bot-heading']);
    // No icon-only button: the old details icon duplicated the 详情 entry.
    expect(html).not.toContain('details-toggle');
    for (const entry of SECONDARY_ENTRIES) expect(html).toContain(`class="${entry.control.slice(1)}"`);
  });

  it('presses only the open section', () => {
    const html = renderToStaticMarkup(createElement(Header, { bot, section: 'plans', onSelect: noop, onMenu: noop }));
    const pressed = buttons(html).filter(button => button.includes('aria-pressed="true"'));
    expect(pressed.map(text)).toEqual(['计划']);
  });
});

describe('side panel', () => {
  it('is one aside titled after its section, with one close button and no tab list of its own', () => {
    const html = renderToStaticMarkup(createElement(SidePanel, {
      section: 'assistant', onClose: noop, children: createElement('p', null, '内容'),
    }));
    expect(html.match(/<aside/gu)).toHaveLength(1);
    expect(html).toContain('aria-label="助手详情"');
    expect(html).toContain('<h2 class="panel-title">助手详情</h2>');
    expect(buttons(html).filter(button => button.includes('aria-label="关闭面板"'))).toHaveLength(1);
    expect(html).not.toContain('<nav');
  });
});

describe('assistant content by section', () => {
  const render = (section: 'plans' | 'library' | 'assistant') =>
    renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], section, onCancelTask: noop }));

  it('renders only the asked section, without an inner tab bar', () => {
    const plans = render('plans');
    expect(plans).toContain('aria-label="添加例行任务"');
    expect(plans).not.toContain('<h3>能力</h3>');
    expect(plans).not.toContain('panel-tabs');
    const library = render('library');
    expect(library).toContain('library-panel');
    expect(library).not.toContain('aria-label="添加例行任务"');
    const assistant = render('assistant');
    expect(assistant).toContain('<h3>能力</h3>');
    expect(assistant).toContain('工作记录');
    expect(assistant).not.toContain('aria-label="添加例行任务"');
    expect(assistant).not.toContain('<aside');
  });
});
