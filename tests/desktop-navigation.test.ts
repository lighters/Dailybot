import { describe, expect, it } from 'vitest';
import { navigationDecision } from '../desktop/electron/src/navigation';

const host = 'http://127.0.0.1:4317';

describe('main window navigation', () => {
  it('runs the menu actions a client link names', () => {
    expect(navigationDecision('dailybot-client://check-updates', host)).toEqual({ kind: 'clientAction', action: 'check-updates' });
  });

  it('keeps pages of the host origin in the app', () => {
    expect(navigationDecision(`${host}/?shell=desktop#settings`, host)).toEqual({ kind: 'inApp' });
  });

  it('sends other ports, other sites, unknown client actions and other schemes out of the app', () => {
    expect(navigationDecision('http://127.0.0.1:4399/', host)).toEqual({ kind: 'external' });
    expect(navigationDecision('https://github.com/lighters/Dailybot', host)).toEqual({ kind: 'external' });
    expect(navigationDecision('dailybot-client://uninstall', host)).toEqual({ kind: 'external' });
    expect(navigationDecision('file:///etc/passwd', host)).toEqual({ kind: 'external' });
  });

  it('keeps nothing in the app before the host is open', () => {
    expect(navigationDecision(`${host}/`, null)).toEqual({ kind: 'external' });
    expect(navigationDecision('not a url', host)).toEqual({ kind: 'external' });
  });
});
