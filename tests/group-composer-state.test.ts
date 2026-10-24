import { expect, test } from 'vitest';
import {
  editGroupDraft, groupMessage, groupSendAttempt, mentionOrder, neverAdmitted, pickGroupMember, restoreGroupDraft, reworkDraft,
  staleGroupSend,
} from '../web/src/group-composer';
import { PENDING_SEND_MAX_AGE_MS } from '../web/src/pending-send';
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

test('被拒的请求（第一次或重放）都没有准入过，清掉待发送记录；服务端错误才保留', () => {
  expect(neverAdmitted(400, '附件不存在或已使用，请重新添加')).toBe(true);
  expect(neverAdmitted(403, GROUP_MENTION_OUTSIDE)).toBe(true);
  // Device access refuses before the route runs: nothing is known about admission, so the request is kept.
  expect(neverAdmitted(401, '请先配对此设备')).toBe(false);
  expect(neverAdmitted(403, '拒绝跨来源请求')).toBe(false);
  // A refused replay was never admitted either: store.once answers an admitted request before any check runs.
  expect(neverAdmitted(404, '引用的消息不存在')).toBe(true);
  expect(neverAdmitted(409, '引用的消息已撤回，不能引用')).toBe(true);
  expect(neverAdmitted(500, '')).toBe(false);
  expect(neverAdmitted(502, '')).toBe(false);
});

test('群里待发送记录超过 24 小时就不再沿用，相同的草稿当作新消息发出', () => {
  const stored = JSON.stringify({ content: '核对', mentions: [], requestId: 'old', savedAt: 1_000 });
  expect(staleGroupSend(stored, 1_000 + PENDING_SEND_MAX_AGE_MS - 1)).toBe(false);
  expect(staleGroupSend(stored, 1_000 + PENDING_SEND_MAX_AGE_MS)).toBe(true);
  expect(staleGroupSend(JSON.stringify({ content: '核对', mentions: [], requestId: 'old' }), Date.now())).toBe(false);
  expect(staleGroupSend('{broken', Date.now())).toBe(false);
});

test('继续修改的草稿只记下作者的身份与位置，不把助手的整份资料存进本机草稿', () => {
  const author = { ...milo, purpose: '整理纪要', ownerId: 'local-owner', status: 'active' };
  const draft = reworkDraft(empty(), author, { id: 'dlv:t1', title: '周报', version: 1 });
  expect(draft.mentions).toEqual([{ botId: 'milo', name: 'Milo', start: 0, end: '@Milo'.length }]);
});

test('在群里继续修改：草稿开头点名作者，请求带上成果，刷新后保留，结果不确定时按原请求重放', () => {
  const result = { id: 'dlv:t1', title: '周报', version: 1 };
  const draft = reworkDraft(editGroupDraft(empty(), '加上风险'), milo, result);
  expect(draft.content).toBe('@Milo 加上风险');
  expect(groupMessage(draft, [milo])).toEqual({ content: '@Milo 加上风险', mentions: ['milo'], revisionOf: 'dlv:t1' });
  const restored = restoreGroupDraft(JSON.stringify(draft));
  expect(restored.revision).toEqual({ ...result, botId: milo.botId });
  expect(groupMessage(restored, [milo]).revisionOf).toBe('dlv:t1');
  const first = groupSendAttempt(groupMessage(draft, [milo]), null, 'original');
  const replay = groupSendAttempt(groupMessage(draft, [milo]), JSON.stringify(first.payload), 'later');
  expect(replay).toEqual({ payload: first.payload, current: true });
  const plain = groupSendAttempt({ content: '@Milo 加上风险', mentions: ['milo'] }, JSON.stringify(first.payload), 'later');
  expect(plain.current).toBe(false);
  // Removing the author's @ makes the draft no longer a rework of that result.
  expect(() => groupMessage(editGroupDraft(draft, '加上风险'), [milo])).toThrow('作者');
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

test('草稿里点了已归档的成员时不回显顺序：这样的消息发不出去', () => {
  const host = { botId: 'host', name: 'Daily', status: 'active' as const };
  let draft = picked(long);
  draft = editGroupDraft(draft, `${draft.content}和 @`);
  draft = pickGroupMember(draft, milo, draft.content.length).draft;
  const active = [{ ...long, status: 'active' as const }, { ...milo, status: 'active' as const }, host];
  expect(mentionOrder(draft, active, host.botId, 3)).toEqual(['研究助手', 'Milo']);
  const archived = [{ ...long, status: 'active' as const }, { ...milo, status: 'archived' as const }, host];
  expect(mentionOrder(draft, archived, host.botId, 3)).toEqual([]);
});
