import { expect, test } from 'vitest';
import { findOffsets, stepMatch } from '../web/src/chat-find';

test('finds every occurrence, ignoring case and full-width forms', () => {
  expect(findOffsets('蓝鲸2048 与 蓝鲸2048', '蓝鲸2048')).toEqual([0, 9]);
  expect(findOffsets('Release v0.1 and RELEASE notes', 'release')).toEqual([0, 17]);
  expect(findOffsets('ＡＢＣ abc', 'abc')).toEqual([0, 4]);
});

test('an empty or whitespace query finds nothing', () => {
  expect(findOffsets('任何内容', '')).toEqual([]);
  expect(findOffsets('任何内容', '   ')).toEqual([]);
});

test('next and previous wrap around the matches', () => {
  expect(stepMatch(0, 3, 1)).toBe(1);
  expect(stepMatch(2, 3, 1)).toBe(0);
  expect(stepMatch(0, 3, -1)).toBe(2);
  expect(stepMatch(0, 0, 1)).toBe(-1);
});
