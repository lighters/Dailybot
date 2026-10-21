import { describe, expect, it } from 'vitest';
import { updatesEnabled } from '../desktop/electron/src/updates/enabled';

const BUNDLE = '/Applications/Dailybot.app';
const PAYLOAD = '/Applications/Dailybot.app/Contents/Resources/host';

describe('whether this run may update itself', () => {
  it('updates only a packaged app inside a bundle', () => {
    expect(updatesEnabled(true, BUNDLE, PAYLOAD)).toBe(true);
  });

  it('leaves a development run and a packaged build outside a bundle alone', () => {
    expect(updatesEnabled(false, BUNDLE, PAYLOAD)).toBe(false);
    expect(updatesEnabled(false, null, PAYLOAD)).toBe(false);
    expect(updatesEnabled(true, null, PAYLOAD)).toBe(false);
  });

  it('leaves an app that must first be moved to Applications alone', () => {
    const mounted = '/Volumes/Dailybot/Dailybot.app';
    expect(updatesEnabled(true, mounted, `${mounted}/Contents/Resources/host`)).toBe(false);
    const translocated = '/private/var/folders/x/AppTranslocation/1234/d/Dailybot.app';
    expect(updatesEnabled(true, translocated, `${translocated}/Contents/Resources/host`)).toBe(false);
  });
});
