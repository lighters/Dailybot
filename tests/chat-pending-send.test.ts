import { expect, test } from 'vitest';
import { PENDING_SEND_MAX_AGE_MS, draftAlreadySent, pendingFresh, readPendingSend } from '../web/src/chat-send';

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

test('待发送记录只在保存后 24 小时内用来查询或沿用', () => {
  const saved = { fingerprint: 'x', id: 'r-1', savedAt: 1_000 };
  expect(pendingFresh(saved, 1_000 + PENDING_SEND_MAX_AGE_MS - 1)).toBe(true);
  expect(pendingFresh(saved, 1_000 + PENDING_SEND_MAX_AGE_MS)).toBe(false);
  expect(pendingFresh({ fingerprint: 'x', id: 'r-1' }, 1_000)).toBe(false);
  expect(pendingFresh(undefined, 1_000)).toBe(false);
});
