import { expect, test } from 'vitest';
import { nextVersion } from '../scripts/release/version.js';

test('nextVersion starts at 0 on a new Shanghai day', () => {
  const now = new Date('2026-10-19T06:00:00Z');
  expect(nextVersion(now, ['v0.20261018.3', 'v0.20261018.0'])).toBe('0.20261019.0');
});

test('nextVersion increments N for a second release the same day', () => {
  const now = new Date('2026-10-19T06:00:00Z');
  expect(nextVersion(now, ['v0.20261019.0', 'v0.20261019.1', 'v0.20261018.9'])).toBe('0.20261019.2');
});

test('nextVersion uses the Shanghai date at 2026-10-19T16:30Z (already 10-20)', () => {
  const now = new Date('2026-10-19T16:30:00Z');
  expect(nextVersion(now, ['v0.20261019.4'])).toBe('0.20261020.0');
});

test('nextVersion ignores malformed tags', () => {
  const now = new Date('2026-10-19T06:00:00Z');
  expect(nextVersion(now, ['v0.20261019.x', 'v0.20261019', 'v1.20261019.7', '0.20261019.5', 'v0.20261019.1'])).toBe('0.20261019.2');
});
