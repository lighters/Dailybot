import type { FakeMessage } from './fake-mail-server.js';

/** "你好，周报" in GBK. */
export const GBK_TEXT = '你好，周报';
const GBK_BYTES = Buffer.from('c4e3bac3a3acd6dcb1a8', 'hex');

export const PLAIN_BODY = '本周例会改到周四，地点：三楼会议室 = 大会议室';
export const LONG_TEXT = '长'.repeat(5000);
export const LONG_ATTACHMENT_NAME = `${'附'.repeat(1000)}.pdf`;

function header(lines: string[]): Buffer {
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'utf8');
}

const QP_TOKENS_PER_LINE = 10;

/** Quoted-printable with every non-ASCII byte escaped and a soft line break every few bytes. */
function quotedPrintable(text: string): Buffer {
  const tokens = [...Buffer.from(text, 'utf8')]
    .map(byte => (byte > 126 || byte === 61 ? `=${byte.toString(16).toUpperCase().padStart(2, '0')}` : String.fromCharCode(byte)));
  const lines: string[] = [];
  for (let at = 0; at < tokens.length; at += QP_TOKENS_PER_LINE) lines.push(tokens.slice(at, at + QP_TOKENS_PER_LINE).join(''));
  return Buffer.from(lines.join('=\r\n'), 'latin1');
}

const plain: FakeMessage = {
  uid: 4,
  flags: ['\\Seen'],
  day: '2026-10-20',
  from: 'Zhang San <zhang@example.com>',
  subject: 'Weekly meeting',
  size: 900,
  header: header([
    'From: =?UTF-8?B?5byg5LiJ?= <zhang@example.com>',
    'To: me@example.com',
    'Subject: =?UTF-8?Q?=E4=BE=8B=E4=BC=9A?= moved',
    'Date: Tue, 20 Oct 2026 10:00:00 +0800',
    'Message-ID: <m4@example.com>',
  ]),
  structure: '("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "QUOTED-PRINTABLE" 200 3 NIL NIL NIL NIL)',
  parts: { TEXT: quotedPrintable(PLAIN_BODY) },
};

const gbkSubject = `=?GB2312?B?${GBK_BYTES.toString('base64')}?=`;
const attachmentName = `=?UTF-8?B?${Buffer.from('周报.pdf').toString('base64')}?=`;

const multipart: FakeMessage = {
  uid: 7,
  flags: [],
  day: '2026-10-21',
  from: 'li@example.com',
  subject: gbkSubject,
  size: 5000,
  header: header([
    'From: Li Si <li@example.com>',
    'To: me@example.com, team@example.com',
    'Cc: boss@example.com',
    `Subject: ${gbkSubject}`,
    'Date: Wed, 21 Oct 2026 18:00:00 +0800',
  ]),
  structure: [
    '(((',
    '"TEXT" "PLAIN" ("CHARSET" "GBK") NIL NIL "BASE64" 16 1 NIL NIL NIL NIL)',
    '("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "BASE64" 80 2 NIL NIL NIL NIL)',
    ' "ALTERNATIVE" ("BOUNDARY" "b2") NIL NIL NIL)',
    `("APPLICATION" "PDF" ("NAME" "${attachmentName}") NIL NIL "BASE64" 1000 NIL`,
    ` ("ATTACHMENT" ("FILENAME" "${attachmentName}")) NIL NIL)`,
    `("APPLICATION" "ZIP" ("NAME" "${LONG_ATTACHMENT_NAME}") NIL NIL "BASE64" 10 NIL NIL NIL NIL)`,
    ' "MIXED" ("BOUNDARY" "b1") NIL NIL NIL)',
  ].join(''),
  parts: {
    '1.1': Buffer.from(GBK_BYTES.toString('base64')),
    '1.2': Buffer.from(Buffer.from('<p>HTML 版本</p>').toString('base64')),
    '2': Buffer.from('JVBERi0='),
  },
};

const html: FakeMessage = {
  uid: 9,
  flags: ['\\Seen', '\\Flagged'],
  day: '2026-10-22',
  from: 'news@example.com',
  subject: 'Newsletter',
  size: 20000,
  header: header(['From: news@example.com', 'Subject: Newsletter', 'Date: Thu, 22 Oct 2026 08:00:00 +0800']),
  structure: '("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "8BIT" 16000 40 NIL NIL NIL NIL)',
  parts: {
    TEXT: Buffer.from(
      `<html><head><style>p{color:red}</style><script>alert(1)</script></head>` +
        `<body><p>Tom &amp; Jerry&nbsp;&lt;3 &#20320;&#x597D;</p><br>${LONG_TEXT}</body></html>`
    ),
  },
};

export const MAILBOXES: Record<string, FakeMessage[]> = {
  INBOX: [plain, multipart, html],
  '&XfJT0ZAB-': [],
  'Work "2026"': [],
  'a"b\\c': [],
};

export const LIST_LINES = [
  '* LIST (\\HasNoChildren) "/" "INBOX"',
  '* LIST (\\HasNoChildren \\Sent) "/" "&XfJT0ZAB-"',
  '* LIST (\\Noselect \\HasChildren) "/" "[Gmail]"',
  '* LIST (\\HasNoChildren) "/" {11}\r\nWork "2026"',
  '* LIST (\\HasNoChildren) "/" "a\\"b\\\\c"',
];
