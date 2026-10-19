import { expect, test } from 'vitest';
import { cleanupActions } from '../scripts/release/cleanup.js';

const nothing = { tagCreated: false, tagPushed: false, releaseCreated: false };

test('cleanup does nothing when this run created nothing (pre-existing tag stays)', () => {
  expect(cleanupActions(nothing, 'unknown')).toEqual([]);
});

test('cleanup removes only the local tag when the push failed', () => {
  expect(cleanupActions({ ...nothing, tagCreated: true }, 'unknown')).toEqual(['delete-local-tag']);
});

test('cleanup removes the draft release and both tags when the draft is still a draft', () => {
  const progress = { tagCreated: true, tagPushed: true, releaseCreated: true };
  expect(cleanupActions(progress, 'draft')).toEqual(['delete-release', 'delete-remote-tag', 'delete-local-tag']);
});

test('cleanup keeps everything when the release turned out to be published', () => {
  const progress = { tagCreated: true, tagPushed: true, releaseCreated: true };
  expect(cleanupActions(progress, 'published')).toEqual([]);
});

test('cleanup keeps everything when the release state cannot be read back', () => {
  const progress = { tagCreated: true, tagPushed: true, releaseCreated: true };
  expect(cleanupActions(progress, 'unknown')).toEqual([]);
});
