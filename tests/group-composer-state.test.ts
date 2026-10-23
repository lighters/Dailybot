import { expect, test } from 'vitest';
import { ApiError } from '../web/src/api';
import {
  editGroupDraft, groupMessage, groupSendAttempt, groupSendSettled, pickGroupMember, restoreGroupDraft,
} from '../web/src/group-composer';

const milo = { botId: 'milo', name: 'Milo' };
const short = { botId: 'short', name: '研究' };
const long = { botId: 'long', name: '研究助手' };
const empty = () => restoreGroupDraft(null);
const picked = (name = milo) => pickGroupMember(editGroupDraft(empty(), '@'), name, 1).draft;

test('恢复群草稿后仍向从列表选中的成员发送，并保留引用', () => {
  const selected = editGroupDraft(picked(), '@Milo 请核对资料');
  const quote = { id: 'quote-1', role: 'user' as const, content: '原始资料' };
  const restored = restoreGroupDraft(JSON.stringify({ ...selected, quote }));
  expect(groupMessage(restored, [milo])).toEqual({
    content: '@Milo 请核对资料', mentions: ['milo'], quoteMessageId: 'quote-1',
  });
});

test('移除第一个点名后，名字包含它的另一位才会执行', () => {
  let draft = picked(short);
  draft = pickGroupMember(editGroupDraft(draft, '@研究 @'), long, 5).draft;
  draft = editGroupDraft(draft, '@研究助手 ', 0);
  expect(groupMessage(draft, [short, long]).mentions).toEqual(['long']);
});

test('同名助手按选择的 ID 发送，编辑其他内容不扩大执行对象', () => {
  const second = { botId: 'second', name: 'Milo' };
  const draft = editGroupDraft(picked(second), '@Milo 请只由你处理');
  expect(groupMessage(draft, [milo, second]).mentions).toEqual(['second']);
});

test('在点名前插入文字时保留其身份；编辑名字后不得静默退化为主助手回答', () => {
  const draft = editGroupDraft(picked(), '请 @Milo ', 2);
  expect(groupMessage(draft, [milo]).mentions).toEqual(['milo']);
  expect(() => groupMessage(editGroupDraft(draft, '请 @Milo2 '), [milo])).toThrow('点名');
});

test('旧的纯文字草稿和失效成员需要重新选择，不能猜测执行对象', () => {
  expect(() => groupMessage(restoreGroupDraft('@Milo 请核对'), [milo])).toThrow('点名');
  expect(() => groupMessage(picked(), [])).toThrow('点名');
  expect(() => groupMessage(picked(), [{ ...milo, name: 'Milo新名字' }])).toThrow('点名');
  expect(groupMessage(restoreGroupDraft('请解释 foo@Milo 邮箱'), [milo]).mentions).toEqual([]);
});

test('修改过点名的文本不能把短名字当成长名字的前缀继续执行', () => {
  expect(() => groupMessage(editGroupDraft(picked(short), '@研究助手 '), [short, long])).toThrow('点名');
});

test('重新打开后重试同一发送会复用请求标识、成员和引用', () => {
  const message = { content: '@Milo 核对', mentions: ['milo'], quoteMessageId: 'quote-1' };
  const first = groupSendAttempt(message, null, 'original');
  const restored = groupSendAttempt(message, JSON.stringify(first.payload), 'different');
  expect(restored).toEqual({ payload: { ...message, requestId: 'original' }, current: true });
});

test('发送结果不确定时即使编辑草稿，也先核对原冻结请求，不用新 ID 重放', () => {
  const old = { content: '@Milo 旧任务', mentions: ['milo'], quoteMessageId: 'quote-1', requestId: 'original' };
  const retry = groupSendAttempt({ content: '新任务', mentions: [] }, JSON.stringify(old), 'different');
  expect(retry).toEqual({ payload: old, current: false });
});

test('损坏的待发送记录不能被当成不存在而创建重复任务', () => {
  expect(() => groupSendAttempt({ content: '核对', mentions: [] }, '{broken', 'different')).toThrow('待发送');
});

test.each(['Milo 2', 'Milo-助手'])('完整点名 %s 不会被内部短名字误认为未绑定', name => {
  const member = { botId: 'long-milo', name };
  expect(groupMessage(picked(member), [milo, member]).mentions).toEqual(['long-milo']);
});

test('成员变化让当前草稿失效时，仍可核对原冻结请求', () => {
  const old = { content: '@Milo 旧任务', mentions: ['milo'], quoteMessageId: 'quote-1', requestId: 'original' };
  expect(groupSendAttempt(undefined, JSON.stringify(old), 'different')).toEqual({ payload: old, current: false });
});

test('重放的冻结请求在准入事务里被拒绝后不再保留；授权拒绝和网络错误仍保留以便核对', () => {
  expect(groupSendSettled(new ApiError('引用的消息已撤回，不能引用', 409), true)).toBe(true);
  expect(groupSendSettled(new ApiError('Bot 已归档或正在归档', 409), true)).toBe(true);
  expect(groupSendSettled(new ApiError('只能 @ 本群的成员', 403), true)).toBe(true);
  // Refused before store.once: the earlier attempt may still have been admitted.
  expect(groupSendSettled(new ApiError('设备授权已过期', 401), true)).toBe(false);
  expect(groupSendSettled(new TypeError('Failed to fetch'), true)).toBe(false);
  expect(groupSendSettled(new ApiError('请求失败，请重试', 502), true)).toBe(false);
  expect(groupSendSettled(new ApiError('设备授权已过期', 401), false)).toBe(true);
});
