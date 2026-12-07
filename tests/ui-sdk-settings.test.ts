import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GeneralSettings } from '../web/src/GeneralSettings';
import { AppearanceSettings } from '../web/src/AppearanceSettings';
import { NotificationSettingsView } from '../web/src/NotificationSettings';
import { UpdatesSettings } from '../web/src/UpdatesSettings';
import { SettingsContext } from '../web/src/settings-context';
import { SettingsButton } from '../web/src/SettingsButton';

const noop = () => {};

it('keeps a busy action in the tab order even when the caller supplied false flags', () => {
  const html = renderToStaticMarkup(createElement(SettingsButton, {
    busy: true, disabled: false, focusableWhenDisabled: false, 'aria-busy': false,
  }, '保存'));
  expect(html).toContain('aria-disabled="true"');
  expect(html).toContain('aria-busy="true"');
  expect(html).not.toMatch(/\sdisabled(?:=|\s|>)/u);
  expect(html).not.toMatch(/tabindex="-1"/iu);
});

it('preserves caller focus, accessibility state and state-dependent styles when idle', () => {
  const html = renderToStaticMarkup(createElement(SettingsButton, {
    busy: false, disabled: true, focusableWhenDisabled: true, 'aria-busy': true,
    className: state => state.disabled ? 'awaiting-confirmation' : 'available',
  }, '保存'));
  expect(html).toContain('aria-disabled="true"');
  expect(html).toContain('aria-busy="true"');
  expect(html).not.toMatch(/\sdisabled(?:=|\s|>)/u);
  expect(html).toContain('settings-button');
  expect(html).toContain('awaiting-confirmation');
});

describe('settings use named ui-sdk controls without changing their actions', () => {
  const hooks = {
    theme: 'light' as const,
    showAll: true,
    onTheme: () => true,
    appearance: { light: 'dailybot', dark: 'dailybot', custom: [] },
    onAppearance: () => true,
    onPreview: noop,
    onToggleShowAll: noop,
    onModelsChanged: noop,
  };
  it('keeps the assistant preference in general and offers appearance at its unique entry', () => {
    const html = renderToStaticMarkup(createElement(SettingsContext.Provider, {
      value: hooks,
    }, createElement(GeneralSettings)));
    expect(html).not.toContain('role="radiogroup"');
    expect(html).toContain('data-slot="switch-thumb"');
    expect(html).toContain('aria-label="显示隐藏与归档的助手"');
  });

  it('renders mode cards and independent light/dark palette choices with accessible names', () => {
    const html = renderToStaticMarkup(createElement(SettingsContext.Provider, {
      value: hooks,
    }, createElement(AppearanceSettings)));
    expect(html).toContain('data-slot="segmented-control"');
    expect(html).toContain('aria-label="配色模式"');
    expect(html.match(/role="radio"/gu)).toHaveLength(3);
    expect(html.match(/data-slot="toggle"/gu)).toHaveLength(12);
    expect(html.match(/aria-pressed="true"/gu)).toHaveLength(2);
    expect(html).toContain('aria-label="浅色使用海洋"');
    expect(html).toContain('aria-label="深色使用海洋"');
    expect(html).toContain('创建主题');
    expect(html).toContain('导入主题');
  });

  it('names each settings region from its visible heading and describes the assistant switch', () => {
    const general = renderToStaticMarkup(createElement(SettingsContext.Provider, {
      value: hooks,
    }, createElement(GeneralSettings)));
    const notifications = renderToStaticMarkup(createElement(NotificationSettingsView, {
      status: { recent: [] }, desktop: false, testing: false, error: '', onTest: noop,
    }));
    const updates = renderToStaticMarkup(createElement(UpdatesSettings, { version: null, desktop: true }));
    for (const markup of [general, notifications, updates]) {
      const regions = [...markup.matchAll(/<section\b[^>]*aria-labelledby="([^"]+)"/gu)];
      expect(regions).toHaveLength(2);
      for (const [, headingId] of regions) expect(markup).toContain(`<h3 id="${headingId}">`);
    }
    const hint = general.match(/aria-describedby="([^"]+)"/u)?.[1];
    expect(hint).toBeTruthy();
    expect(general).toContain(`<small id="${hint}">左栏也列出你隐藏或归档的助手</small>`);
  });

  it('keeps notification actions named and unavailable while a request is running', () => {
    const html = renderToStaticMarkup(createElement(NotificationSettingsView, {
      status: { recent: [] }, desktop: false, testing: true, error: '', onTest: noop,
    }));
    expect(html).toContain('data-slot="button"');
    expect(html).toContain('发送测试通知');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('dailybot-client://notification-settings');
  });

  it('keeps native update links and accurately describes the public channel', () => {
    const html = renderToStaticMarkup(createElement(UpdatesSettings, { version: null, desktop: true }));
    expect(html).toContain('href="dailybot-client://check-updates"');
    expect(html).toContain('href="dailybot-client://update-settings"');
    expect(html).toContain('不需要 GitHub 账号或更新令牌');
    expect(html).not.toContain('设置或清除');
    expect(html.match(/data-slot="button"/gu)).toHaveLength(2);
    expect(html).not.toContain('aria-disabled');
  });
});
