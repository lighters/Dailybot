import { expect, test } from 'vitest';
import { groupReferenceNote } from '../web/src/GroupConversation';

test('成功前序含真实回复时保留原参考说明', () => {
  expect(groupReferenceNote([
    { botName: '甲', status: 'succeeded', response: '合成回复甲' },
    { botName: '乙', status: 'succeeded', response: '合成回复乙' },
  ])).toBe('参考了甲、乙的回复');
});

test('前序停止且没有回复时只说明停止事实，不声称参考了回复', () => {
  expect(groupReferenceNote([{ botName: '甲', status: 'cancelled' }])).toBe('甲已停止，未提供回复');
});

test('前序失败且没有回复时显示未完成', () => {
  expect(groupReferenceNote([{ botName: '甲', status: 'failed' }])).toBe('甲未完成，未提供回复');
});

test('混合前序分别显示有回复与无回复的事实', () => {
  expect(groupReferenceNote([
    { botName: '甲', status: 'cancelled' },
    { botName: '乙', status: 'succeeded', response: '合成回复乙' },
  ])).toBe('参考了乙的回复；甲已停止，未提供回复');
});

test('空白响应不算真实回复，异常的已成功空响应也如实展示', () => {
  expect(groupReferenceNote([{ botName: '甲', status: 'succeeded', response: '  \n ' }])).toBe('甲未提供回复');
});

test('有已保存回复但任务失败时仍可说明参考其回复，不把状态当作无回复', () => {
  expect(groupReferenceNote([
    { botName: '甲', status: 'failed', response: '已保留的合成部分回复' },
  ])).toBe('参考了甲的回复');
});

test('没有前序不显示参考说明', () => {
  expect(groupReferenceNote(undefined)).toBeUndefined();
  expect(groupReferenceNote([])).toBeUndefined();
});
