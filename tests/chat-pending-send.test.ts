import { expect, test } from 'vitest';
import { readPendingSend, settlesPending } from '../web/src/chat-send';

test('本机保存的待发送记录带着完整请求；旧格式和坏记录都不当成可重放的请求', () => {
  const body = { content: '按附件整理', requestId: 'r-1', attachmentIds: ['f1'], noteIds: ['n1'], quoteMessageId: 'q', revisionOf: 'd' };
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1', body }))).toEqual({ fingerprint: 'x', id: 'r-1', body });
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1' }))).toEqual({ fingerprint: 'x', id: 'r-1' });
  expect(readPendingSend('{broken')).toBeUndefined();
  expect(readPendingSend(null)).toBeUndefined();
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1', body: { content: 1 } }))).toEqual({ fingerprint: 'x', id: 'r-1' });
});

test('重放上一条时：宿主拒绝说明它没进去过，可以丢掉；设备授权或服务端错误时什么都不知道，要保留', () => {
  expect(settlesPending(409)).toBe(true);
  expect(settlesPending(404)).toBe(true);
  expect(settlesPending(400)).toBe(true);
  expect(settlesPending(401)).toBe(false);
  expect(settlesPending(403)).toBe(false);
  expect(settlesPending(500)).toBe(false);
});
