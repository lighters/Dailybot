import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { railMenuItems } from '../web/src/bot-list';
import { ArchiveBotDialog, RailMenu } from '../web/src/RailMenu';
import { BotProfile } from '../web/src/BotProfile';
import { botLink } from '../web/src/shell';

const main: BotDefinition = {
  botId: '7d0c1f8e-0a6e-4c5b-9d2b-3f4a5b6c7d8e', ownerId: 'o', name: 'Daily', purpose: '你的主助手', profileVersion: 1,
  status: 'active', pinned: false, hidden: false, isMain: true, color: '#168a83',
  createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z',
};
const writer: BotDefinition = { ...main, botId: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9', name: '周报', isMain: false };
const noop = () => {};
const labels = (bot: BotDefinition, canCopy = true) => railMenuItems(bot, canCopy).map(item => item.label);

// After Grok Bot's avatar menu, offering only what Dailybot can really do (AGENTS.md: no fake executable buttons):
// there are no folders to move to, unread marks come from plan results only, and an assistant is archived, not deleted.
describe('rail menu items', () => {
  it('offers pin, copy link, hide and archive for an active specialist, archive last as the danger item', () => {
    const items = railMenuItems(writer, true);
    expect(items.map(item => item.label)).toEqual(['置顶', '复制链接', '从列表隐藏', '归档']);
    expect(items.map(item => Boolean(item.danger))).toEqual([false, false, false, true]);
  });

  it('turns pin and hide into their undo once they are on', () => {
    expect(labels({ ...writer, pinned: true, hidden: true })).toEqual(['取消置顶', '复制链接', '在列表中显示', '归档']);
  });

  it('leaves the main assistant only the link: it always leads the rail and cannot be hidden or archived', () => {
    expect(labels(main)).toEqual(['复制链接']);
  });

  it('offers restore for an archived assistant and nothing that changes one being archived', () => {
    expect(labels({ ...writer, status: 'archived' })).toEqual(['复制链接', '恢复']);
    expect(labels({ ...writer, status: 'archiving' })).toEqual(['复制链接']);
  });

  it('leaves out copy where the page has no clipboard (plain HTTP on the phone)', () => {
    expect(labels(writer, false)).toEqual(['置顶', '从列表隐藏', '归档']);
    expect(labels(main, false)).toEqual([]);
  });
});

describe('assistant link', () => {
  it('opens that assistant on this host, without the Mac client marker', () => {
    expect(botLink({ origin: 'http://127.0.0.1:4317', pathname: '/' }, writer.botId))
      .toBe(`http://127.0.0.1:4317/#open/${writer.botId}`);
  });
});

describe('rail menu', () => {
  it('is one labelled menu of menuitems at the given point, the danger item styled apart', () => {
    const html = renderToStaticMarkup(createElement(RailMenu, {
      bot: writer, name: '周报', point: { x: 40, y: 120 }, canCopy: true, opener: null, onAction: noop, onClose: noop,
    }));
    expect(html.match(/role="menu"/gu)).toHaveLength(1);
    expect(html).toContain('aria-label="周报 的操作"');
    expect(html.match(/role="menuitem"/gu)).toHaveLength(4);
    expect(html).toContain('left:40px');
    expect(html).toContain('top:120px');
    expect(html.match(/rail-menu-danger/gu)).toHaveLength(1);
  });

  it('asks before archiving, in the page, with archive as the confirming action', () => {
    const html = renderToStaticMarkup(createElement(ArchiveBotDialog, { name: '周报', busy: false, onConfirm: noop, onCancel: noop }));
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('归档“周报”？');
    expect(html).toContain('>取消<');
    expect(html).toMatch(/<button[^>]*class="[^"]*\bdanger\b[^"]*"[^>]*>/u);
    expect(html).toContain('>归档<');
    expect(html).not.toContain('role="alert"');
  });

  it('keeps a failed archive in the dialog, where the reader is looking', () => {
    const html = renderToStaticMarkup(createElement(ArchiveBotDialog, {
      name: '周报', busy: false, error: '网络中断', onConfirm: noop, onCancel: noop,
    }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('网络中断');
  });
});

// 编辑助手 holds the same actions as the menu (review 2026-10-22): same names, same gating, one code path.
describe('编辑助手 actions', () => {
  const actions = (bot: BotDefinition) => {
    const html = renderToStaticMarkup(createElement(BotProfile, { bot, onUpdated: noop, onAction: noop, onClose: noop }));
    const section = html.slice(html.indexOf('profile-actions'));
    return (section.match(/<button[^>]*>.*?<\/button>/gu) ?? []).map(button => button.replace(/<[^>]+>/gu, '').trim());
  };

  it('names pin, hide and archive as the menu does', () => {
    expect(actions(writer)).toEqual(['复制助手', '置顶', '从列表隐藏', '归档']);
    expect(actions({ ...writer, pinned: true, hidden: true })).toEqual(['复制助手', '取消置顶', '在列表中显示', '归档']);
    expect(actions({ ...writer, status: 'archived' })).toEqual(['复制助手', '恢复']);
  });

  it('is titled 编辑助手 like the control that opens it, and its close says so', () => {
    const html = renderToStaticMarkup(createElement(BotProfile, { bot: writer, onUpdated: noop, onAction: noop, onClose: noop }));
    expect(html).toMatch(/<h2 id="profile-title">编辑助手<\/h2>/u);
    expect(html).toContain('aria-label="关闭编辑助手"');
    expect(html).not.toContain('的工作方式');
    expect(html).not.toContain('关闭设置');
  });

  it('marks archive as the danger action, as the menu does', () => {
    const html = renderToStaticMarkup(createElement(BotProfile, { bot: writer, onUpdated: noop, onAction: noop, onClose: noop }));
    expect(html).toMatch(/<button[^>]*class="[^"]*danger[^"]*"[^>]*>归档<\/button>/u);
    expect(html).not.toMatch(/<button[^>]*class="[^"]*danger[^"]*"[^>]*>置顶<\/button>/u);
  });

  it('offers the main assistant no pin, hide or archive, as the menu does', () => {
    expect(actions(main)).toEqual(['复制助手']);
  });
});
