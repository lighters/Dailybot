import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GeneralSettings } from '../web/src/GeneralSettings';
import { NotificationSettingsView } from '../web/src/NotificationSettings';
import { UpdatesSettings } from '../web/src/UpdatesSettings';
import { SettingsContext } from '../web/src/settings-context';

const noop = () => {};

describe('settings use named ui-sdk controls without changing their actions', () => {
  it('renders theme as a single-choice group and the assistant preference as a switch', () => {
    const html = renderToStaticMarkup(createElement(SettingsContext.Provider, {
      value: { theme: 'light', showAll: true, onTheme: noop, onToggleShowAll: noop, onModelsChanged: noop },
    }, createElement(GeneralSettings)));
    expect(html).toContain('data-slot="segmented-control"');
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="主题"');
    expect(html.match(/role="radio"/gu)).toHaveLength(3);
    expect(html).toContain('data-slot="switch-thumb"');
    expect(html).toContain('aria-label="显示隐藏与归档的助手"');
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
