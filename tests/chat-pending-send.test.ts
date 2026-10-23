import { expect, test } from 'vitest';
import { readPendingSend } from '../web/src/chat-send';

test('本机保存的待发送记录带着完整请求；旧格式和坏记录都不当成可重放的请求', () => {
  const body = { content: '按附件整理', requestId: 'r-1', attachmentIds: ['f1'], noteIds: ['n1'], quoteMessageId: 'q', revisionOf: 'd' };
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1', body, savedAt: 5 }))).toEqual({ fingerprint: 'x', id: 'r-1', body, savedAt: 5 });
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1' }))).toEqual({ fingerprint: 'x', id: 'r-1' });
  expect(readPendingSend('{broken')).toBeUndefined();
  expect(readPendingSend(null)).toBeUndefined();
  expect(readPendingSend(JSON.stringify({ fingerprint: 'x', id: 'r-1', body: { content: 1 } }))).toEqual({ fingerprint: 'x', id: 'r-1' });
});
