import { expect, test } from 'vitest';
import {
  editGroupDraft, groupMessage, groupSendAttempt, mentionOrder, neverAdmitted, pickGroupMember, restoreGroupDraft,
} from '../web/src/group-composer';
import { ATTACHMENT_MISSING } from '../src/contracts/library-context';
import { GROUP_MENTION_OUTSIDE } from '../src/contracts/group-chat';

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

test('带附件的群消息结果不确定时，按原来的附件重放；附件变了就不算当前草稿', () => {
  const message = { content: '按附件整理', mentions: [], attachmentIds: ['file-1'] };
  const first = groupSendAttempt(message, null, 'original');
  expect(first.payload).toEqual({ ...message, requestId: 'original' });
  const replay = groupSendAttempt(message, JSON.stringify(first.payload), 'different');
  expect(replay).toEqual({ payload: { ...message, requestId: 'original' }, current: true });
  const changed = groupSendAttempt({ ...message, attachmentIds: ['file-2'] }, JSON.stringify(first.payload), 'different');
  expect(changed).toEqual({ payload: { ...message, requestId: 'original' }, current: false });
  const broken = JSON.stringify({ ...first.payload, attachmentIds: [1] });
  expect(() => groupSendAttempt(message, broken, 'different')).toThrow('待发送');
});

test('重放的群消息因附件已不在被拒时清掉待发送记录，其他被拒的重放仍保留', () => {
  expect(neverAdmitted(400, ATTACHMENT_MISSING, true)).toBe(true);
  expect(neverAdmitted(403, GROUP_MENTION_OUTSIDE, true)).toBe(true);
  expect(neverAdmitted(409, '群里还有消息在进行', true)).toBe(false);
  expect(neverAdmitted(409, '群里还有消息在进行', false)).toBe(true);
  expect(neverAdmitted(500, ATTACHMENT_MISSING, false)).toBe(false);
});

test('发送前回显的顺序就是发出时冻结的顺序：失效的点名、超过上限时不显示，同名的两位各算一位', () => {
  const host = { botId: 'host', name: 'Daily' };
  let draft = picked(long);
  draft = editGroupDraft(draft, `${draft.content}和 @`);
  draft = pickGroupMember(draft, milo, draft.content.length).draft;
  draft = editGroupDraft(draft, `${draft.content}@`);
  draft = pickGroupMember(draft, host, draft.content.length).draft;
  expect(mentionOrder(draft, [long, milo, host], host.botId, 3)).toEqual(['研究助手', 'Milo']);
  expect(mentionOrder(draft, [long, milo, host], host.botId, 1)).toEqual([]);
  expect(mentionOrder({ ...draft, needsMentionSelection: true }, [long, milo, host], host.botId, 3)).toEqual([]);
  // A member who left, or was renamed, makes the draft unsendable as it is.
  expect(mentionOrder(draft, [long, host], host.botId, 3)).toEqual([]);
  const twin = { botId: 'twin', name: 'Milo' };
  let twins = picked(milo);
  twins = editGroupDraft(twins, `${twins.content} @`);
  twins = pickGroupMember(twins, twin, twins.content.length).draft;
  expect(mentionOrder(twins, [milo, twin, host], host.botId, 3)).toEqual(['Milo', 'Milo']);
});
