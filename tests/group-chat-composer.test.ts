import { expect, test } from 'vitest';
import { composerKey } from '../web/src/GroupConversation';

const key = (name: string, extra: { shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {}) =>
  ({ key: name, shiftKey: false, ...extra });

test('有 @ 列表时方向键移动、Enter / Tab 选中、Escape 关闭；没有列表时 Enter 发送、Shift+Enter 换行', () => {
  expect(composerKey(key('ArrowDown'), true)).toBe('next');
  expect(composerKey(key('ArrowUp'), true)).toBe('previous');
  expect(composerKey(key('Enter'), true)).toBe('choose');
  expect(composerKey(key('Tab'), true)).toBe('choose');
  expect(composerKey(key('Escape'), true)).toBe('close');
  expect(composerKey(key('Enter'), false)).toBe('send');
  expect(composerKey(key('Enter', { shiftKey: true }), false)).toBeUndefined();
  expect(composerKey(key('Escape'), false)).toBeUndefined();
});

test('输入法组字时（isComposing 或 keyCode 229）Escape、Enter 都留给输入法', () => {
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(composerKey(key('Escape', composing), true)).toBeUndefined();
    expect(composerKey(key('Enter', composing), true)).toBeUndefined();
    expect(composerKey(key('Enter', composing), false)).toBeUndefined();
  }
});
