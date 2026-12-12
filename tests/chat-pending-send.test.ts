import { expect, test } from 'vitest';
import { draftAlreadySent, readPendingSend, resendRequest } from '../web/src/chat-send';
import { PENDING_SEND_MAX_AGE_MS, pendingFresh } from '../web/src/pending-send';

test('本机保存的待发送记录带着完整请求；旧格式和坏记录都不当成可重放的请求', () => {
  const body = {
    content: '按附件整理', requestId: 'r-1', attachmentIds: ['f1'], noteIds: ['n1'], quoteMessageId: 'q', revisionOf: 'd',
  };
  const stored = { fingerprint: 'x', id: 'r-1', body, savedAt: 5 };
  expect(readPendingSend(JSON.stringify(stored))).toEqual(stored);
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1' }))).toEqual({ fingerprint: 'x', id: 'r-1' });
  expect(readPendingSend('{broken')).toBeUndefined();
  expect(readPendingSend(null)).toBeUndefined();
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1', body: { content: 1 } }))).toEqual({ fingerprint: 'x', id: 'r-1' });
});

const sent = { content: '整理', requestId: 'r-1', attachmentIds: ['a'], noteIds: ['n1'], quoteMessageId: 'q', revisionOf: 'd' };

test('待发送记录核对应用、资源和连接版本，切换资料不会清除新草稿', () => {
  const appSource = { connectorId: 'gitee', resource: 'team/doc', revision: 1 };
  const body = { ...sent, appSource };
  const read = (source: object) =>
    readPendingSend(JSON.stringify({ id: 'r-1', fingerprint: 'x', body: { ...sent, appSource: source } }));
  expect(read(appSource)?.body).toEqual(body);
  expect(read({})?.body).toBeUndefined();
  expect(draftAlreadySent(body, { content: '整理', appSource })).toBe(true);
  expect(draftAlreadySent(body, { content: '整理' })).toBe(false);
  for (const patch of [{ connectorId: 'github' }, { revision: 2 }, { resource: 'team/api' }]) {
    expect(draftAlreadySent(body, { content: '整理', appSource: { ...appSource, ...patch } })).toBe(false);
  }
});

test('刷新后附件和资料选择没了、文字相同，算同一条已发出的消息', () => {
  expect(draftAlreadySent(sent, { content: '整理' })).toBe(true);
  expect(draftAlreadySent(sent, { content: '整理', attachmentIds: ['a'], quoteMessageId: 'q', revisionOf: 'd' })).toBe(true);
});

test('换了附件、加了资料、引用或修改对象，草稿不算已发出，要保留', () => {
  expect(draftAlreadySent(sent, { content: '整理', attachmentIds: ['b'] })).toBe(false);
  expect(draftAlreadySent(sent, { content: '整理', noteIds: ['n2'] })).toBe(false);
  expect(draftAlreadySent(sent, { content: '整理', quoteMessageId: 'other' })).toBe(false);
  expect(draftAlreadySent(sent, { content: '整理', revisionOf: 'other' })).toBe(false);
  expect(draftAlreadySent(sent, { content: '整理一下' })).toBe(false);
});

test('同一源消息的不同动态条目分别核对；刷新丢失引用仍可确认已发送', () => {
  const body = { ...sent, digestItemIndex: 0 };
  const stored = { fingerprint: 'digest', id: 'r-1', body };
  expect(readPendingSend(JSON.stringify(stored))?.body).toEqual(body);
  expect(draftAlreadySent(body, { content: '整理', quoteMessageId: 'q', digestItemIndex: 1 })).toBe(false);
  expect(draftAlreadySent(body, { content: '整理', quoteMessageId: 'q' })).toBe(false);
  expect(draftAlreadySent(body, { content: '整理', quoteMessageId: 'q', digestItemIndex: 0 })).toBe(true);
  expect(draftAlreadySent(body, { content: '整理' })).toBe(true);
  for (const digestItemIndex of [-1, 0.5, 8, '0']) {
    const bad = { ...stored, body: { ...body, digestItemIndex } };
    expect(readPendingSend(JSON.stringify(bad))?.body).toBeUndefined();
  }
});

test('待发送记录只在保存后 24 小时内用来查询或沿用', () => {
  expect(pendingFresh(1_000, 1_000 + PENDING_SEND_MAX_AGE_MS - 1)).toBe(true);
  expect(pendingFresh(1_000, 1_000 + PENDING_SEND_MAX_AGE_MS)).toBe(false);
  expect(pendingFresh(undefined, 1_000)).toBe(false);
});

test('重新发送计划运行或交办的消息时，再点一次仍是同一个请求，回应丢失也不会发出第二条', () => {
  const run = { taskId: 't-run', prompt: '整理周报', origin: 'routine' as const };
  const handoff = { taskId: 't-child', prompt: '查一下', parentTaskId: 't-main' };
  expect(resendRequest(run)).toEqual(resendRequest(run));
  expect(resendRequest(run)).toEqual({ content: '整理周报', requestId: 'resend:t-run' });
  const appSource = { connectorId: 'gitee', resource: 'acme/docs', revision: 3 };
  expect(resendRequest({ ...run, appSource })).toEqual({ content: run.prompt, requestId: 'resend:t-run', appSource });
  expect(resendRequest({ ...run, origin: 'chat', appSource })).toEqual({
    content: run.prompt, requestId: 'resend:t-run', resendOf: run.taskId,
  });
  expect(resendRequest(handoff)).toEqual({ content: '查一下', requestId: 'resend:t-child' });
  expect(resendRequest({ taskId: 't-own', prompt: '你好' })).toEqual({ content: '你好', requestId: 'resend:t-own', resendOf: 't-own' });
});
