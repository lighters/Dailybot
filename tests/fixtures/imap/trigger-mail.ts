import type { FakeMessage } from './fake-mail-server.js';

/**
 * A plain-text UTF-8 mail as a fake folder holds it, for plan-trigger tests.
 * `headers` are raw lines placed before the others, as delivery headers are; the fake server
 * returns the whole header block for any HEADER.FIELDS request, like a lax server would.
 */
export function triggerMail(
  uid: number,
  mail: { from: string; to: string; subject: string; body: string; headers?: readonly string[] }
): FakeMessage {
  const body = Buffer.from(mail.body, 'utf8');
  const subject = `=?UTF-8?B?${Buffer.from(mail.subject).toString('base64')}?=`;
  const lines = [
    ...(mail.headers ?? []),
    `From: ${mail.from}`,
    `To: ${mail.to}`,
    `Subject: ${subject}`,
    'Date: Fri, 23 Oct 2026 09:00:00 +0800',
    '',
    '',
  ];
  return {
    uid,
    flags: [],
    day: '2026-10-23',
    from: mail.from,
    subject: mail.subject,
    size: body.length + 200,
    header: Buffer.from(lines.join('\r\n'), 'utf8'),
    structure: `("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "8BIT" ${body.length} 1 NIL NIL NIL NIL)`,
    parts: { TEXT: body },
  };
}
