import { describe, expect, it } from 'vitest';
import { clientAction, NOTIFICATION_SETTINGS_URL } from '../desktop/electron/src/client-links';

describe('client links', () => {
  it('names only the menu actions', () => {
    expect(clientAction('dailybot-client://check-updates')).toBe('check-updates');
    expect(clientAction('dailybot-client://update-settings')).toBe('update-settings');
    expect(clientAction('dailybot-client://notification-settings')).toBe('notification-settings');
  });

  it('ignores other actions and other schemes', () => {
    expect(clientAction('dailybot-client://uninstall')).toBeNull();
    expect(clientAction('http://127.0.0.1:4317/#settings/updates')).toBeNull();
    expect(clientAction('https://check-updates/')).toBeNull();
  });

  it('returns null for a string that is not a URL', () => {
    expect(clientAction('not a url')).toBeNull();
    expect(clientAction('')).toBeNull();
  });

  it('exposes the system notification settings page', () => {
    expect(NOTIFICATION_SETTINGS_URL).toBe('x-apple.systempreferences:com.apple.Notifications-Settings.extension');
  });
});
