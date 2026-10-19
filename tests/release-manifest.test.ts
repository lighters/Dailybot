import { expect, test } from 'vitest';
import { buildManifest } from '../scripts/release/manifest.js';

test('buildManifest writes the darwin-aarch64 entry', () => {
  const text = buildManifest({
    version: '0.20261019.0',
    notes: '- a',
    pubDate: '2026-10-19T14:00:00Z',
    assetApiUrl: 'https://api.github.com/repos/lighters/Dailybot/releases/assets/1',
    signature: 'sig',
  });
  expect(text.endsWith('\n')).toBe(true);
  expect(JSON.parse(text)).toEqual({
    version: '0.20261019.0',
    notes: '- a',
    pub_date: '2026-10-19T14:00:00Z',
    platforms: {
      'darwin-aarch64': { url: 'https://api.github.com/repos/lighters/Dailybot/releases/assets/1', signature: 'sig' },
    },
  });
});
