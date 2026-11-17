import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsDialog, SETTINGS_SECTIONS } from '../web/src/SettingsDialog';
import { settingsHash, settingsSectionFromHash } from '../web/src/settings-hash';
import { UpdatesSettings } from '../web/src/UpdatesSettings';

describe('settings routing', () => {
  it('opens a known section from the URL hash and ignores anything else', () => {
    expect(settingsSectionFromHash('#settings/general')).toBe('general');
    expect(settingsSectionFromHash('#settings/appearance')).toBe('appearance');
    expect(settingsSectionFromHash('#settings/computer')).toBe('computer');
    expect(settingsSectionFromHash('#settings/usage')).toBe('usage');
    expect(settingsSectionFromHash('#settings/updates')).toBe('updates');
    for (const hash of ['', '#', '#settings', '#settings/', '#settings/billing', '#other/usage']) {
      expect(settingsSectionFromHash(hash)).toBeUndefined();
    }
    for (const id of ['models', 'channels', 'appshots', 'search']) {
      expect(settingsSectionFromHash(`#settings/${id}`)).toBe(id);
    }
    expect(settingsHash('usage')).toBe('#settings/usage');
  });
});

describe('settings dialog', () => {
  it('lists the real sections with the open one marked and titled', () => {
    expect(SETTINGS_SECTIONS.map(section => section.label)).toEqual([
      '通用', '外观', '通知', '模型服务', '应用连接', '消息渠道', '应用快照', '电脑操作',
      '联网搜索', '共用记忆', '技能', '权限', '用量与预算', '更新',
    ]);
    const html = renderToStaticMarkup(createElement(SettingsDialog, { section: 'updates', onSection() {}, onClose() {} }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-label="搜索设置"');
    expect(html).toContain('连接与沟通');
    expect(html).toContain('上下文与工具');
    expect(html).toContain('返回设置目录');
    expect(html).toContain('aria-label="关闭设置"');
    expect(html).toMatch(/aria-current="page"[^>]*>.*更新/su);
    expect(html).toMatch(/<h2[^>]*>更新<\/h2>/u);
  });
});

describe('updates section', () => {
  const version = { version: '0.20261019.5', commit: '4acca47a1b2c', builtAt: '2026-10-19T12:00:00Z', dirty: false };
  it('shows the running version everywhere', () => {
    const html = renderToStaticMarkup(createElement(UpdatesSettings, { version, desktop: false }));
    expect(html).toContain('Dailybot 0.20261019.5');
    expect(html).toContain('4acca47');
    expect(html).not.toContain('dailybot-client://');
  });
  it('offers the client update actions only inside the Mac client', () => {
    const html = renderToStaticMarkup(createElement(UpdatesSettings, { version, desktop: true }));
    expect(html).toContain('href="dailybot-client://check-updates"');
    expect(html).toContain('href="dailybot-client://update-settings"');
  });
  it('says plainly when the host has no build information', () => {
    expect(renderToStaticMarkup(createElement(UpdatesSettings, { version: null, desktop: false }))).toContain('开发版本');
  });
});
