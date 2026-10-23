import { expect, test } from 'vitest';
import { freeErrorOf } from '../src/models/free-model.js';
import { FREE_ERROR_TYPES } from '../src/contracts/free-errors.js';

test('免费网关的错误头只认网关定义的取值，其他值当作没有', () => {
  for (const type of FREE_ERROR_TYPES) {
    expect(freeErrorOf(new Headers({ 'x-dailybot-free-error': type }))).toBe(type);
  }
  expect(freeErrorOf(new Headers({ 'x-dailybot-free-error': 'INVITE_INVALID' }))).toBeUndefined();
  expect(freeErrorOf(new Headers({ 'x-dailybot-free-error': 'quota' }))).toBeUndefined();
  expect(freeErrorOf(new Headers())).toBeUndefined();
});
