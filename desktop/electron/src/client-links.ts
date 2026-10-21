// The remote host page has no IPC. The few client actions it may ask for are plain links with this scheme:
// the main window's navigation hook runs the action and cancels the navigation. Every action is one the menu
// bar already offers, so a link can never do more than a click in the menu could. Opening the system
// notification settings only shows the page where the user changes the permission themselves.

const SCHEME = 'dailybot-client:';

export const NOTIFICATION_SETTINGS_URL = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension';

export type ClientAction = 'check-updates' | 'update-settings' | 'notification-settings';

const ACTIONS: readonly ClientAction[] = ['check-updates', 'update-settings', 'notification-settings'];

export function clientAction(url: string): ClientAction | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== SCHEME) return null;
  return ACTIONS.find((action) => action === parsed.host) ?? null;
}
