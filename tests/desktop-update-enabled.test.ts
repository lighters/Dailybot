import { describe, expect, it } from 'vitest';
import { updatesEnabled } from '../desktop/electron/src/updates/enabled';

describe('whether this run may update itself', () => {
  it('updates only a packaged app inside a bundle', () => {
    expect(updatesEnabled(true, '/Applications/Dailybot.app')).toBe(true);
  });

  it('leaves a development run and a packaged build outside a bundle alone', () => {
    expect(updatesEnabled(false, '/Applications/Dailybot.app')).toBe(false);
    expect(updatesEnabled(false, null)).toBe(false);
    expect(updatesEnabled(true, null)).toBe(false);
  });
});
