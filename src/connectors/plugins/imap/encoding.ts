/**
 * Mail text arrives in many encodings. Node's TextDecoder (full ICU) already reads GBK/GB2312/GB18030, Big5,
 * Shift_JIS and the ISO/Windows code pages, so no dependency is needed for the mail QQ and 163 send.
 */

const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/gu;
const ENCODED_RUN = /(?:=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)+/gu;
const BETWEEN_WORDS = /(\?=)\s+(=\?)/gu;
const PRINTABLE = /[\x20-\x7e]/u;

function decoder(charset: string): TextDecoder {
  // RFC 2231 allows a language suffix (utf-8*zh); an unknown label throws RangeError and is read as UTF-8.
  try {
    return new TextDecoder(charset.split('*')[0]?.trim() || 'utf-8');
  } catch {
    return new TextDecoder('utf-8');
  }
}

function decodeCharset(bytes: Uint8Array, charset: string): string {
  return decoder(charset).decode(bytes);
}

/**
 * Bytes with no declared charset: UTF-8 when valid, otherwise GB18030, the usual raw 8-bit header in Chinese mail.
 * `cut` bytes stopped at a fetch cap that can end inside a character: streaming drops only that partial tail, so
 * valid UTF-8 is not read as GB18030. Complete bytes stay strict, since a GB18030 tail can look like partial UTF-8.
 */
export function decodeUnlabelled(bytes: Uint8Array, cut = false): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: cut });
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

function quotedPrintable(text: string, header: boolean): Buffer {
  const source = header ? text.replace(/_/gu, ' ') : text.replace(/=\r?\n/gu, '');
  const bytes: number[] = [];
  for (let at = 0; at < source.length; at++) {
    const hex = source[at] === '=' ? source.slice(at + 1, at + 3) : '';
    if (/^[0-9A-Fa-f]{2}$/u.test(hex)) {
      bytes.push(parseInt(hex, 16));
      at += 2;
    } else {
      bytes.push(source.charCodeAt(at) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/**
 * RFC 2047 encoded words; whitespace between two adjacent words is not part of the text. Some mailers split a
 * multi-byte character across two words, so adjacent words in one charset are decoded as one byte run.
 */
export function decodeHeaderWords(value: string): string {
  return value.replace(BETWEEN_WORDS, '$1$2').replace(ENCODED_RUN, run => {
    const groups: { charset: string; bytes: Buffer[] }[] = [];
    for (const [, charset, kind, text] of run.matchAll(ENCODED_WORD)) {
      const bytes = kind.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : quotedPrintable(text, true);
      const last = groups.at(-1);
      if (last?.charset.toLowerCase() === charset.toLowerCase()) last.bytes.push(bytes);
      else groups.push({ charset, bytes: [bytes] });
    }
    return groups.map(group => decodeCharset(Buffer.concat(group.bytes), group.charset)).join('');
  });
}

/** A body part's bytes after its Content-Transfer-Encoding, read in its charset (UTF-8 or GB18030 when unlabelled). */
export function decodeBody(raw: Buffer, transferEncoding: string, charset: string | undefined, cut = false): string {
  const encoding = transferEncoding.toLowerCase();
  const text = raw.toString('latin1');
  const bytes = encoding === 'base64'
    ? Buffer.from(text.replace(/[^A-Za-z0-9+/=]/gu, ''), 'base64')
    : encoding === 'quoted-printable'
      ? quotedPrintable(text, false)
      : raw;
  return charset ? decodeCharset(bytes, charset) : decodeUnlabelled(bytes, cut);
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** More HTML than this is never converted: the fetched body is already capped, this bounds the work itself. */
const HTML_CHARACTERS = 256 * 1024;
const DROPPED_BLOCKS = ['script', 'style', 'head'];
const NAME_CHARACTER = /[a-z0-9-]/u;

/**
 * Removes <tag …>…</tag> blocks with index scans. A lazy regex here is quadratic: a message full of "<script" with
 * no closing tag would hold the host's single event loop for seconds.
 */
function withoutBlock(html: string, lower: string, tag: string): string {
  let out = '';
  let kept = 0;
  let from = 0;
  for (;;) {
    const open = lower.indexOf(`<${tag}`, from);
    if (open < 0) break;
    from = open + tag.length + 1;
    // <header> is not <head>.
    if (NAME_CHARACTER.test(lower[from] ?? '')) continue;
    out += html.slice(kept, open);
    const close = lower.indexOf(`</${tag}`, from);
    const end = close < 0 ? -1 : lower.indexOf('>', close);
    kept = end < 0 ? html.length : end + 1;
    if (end < 0) break;
    from = kept;
  }
  return out + html.slice(kept);
}

/** Enough of HTML for reading a message: tags, scripts and styles removed, blocks on their own lines. */
export function htmlToText(source: string): string {
  let html = source.slice(0, HTML_CHARACTERS);
  for (const tag of DROPPED_BLOCKS) {
    // ASCII-only lower-casing keeps every index the same as in `html`.
    html = withoutBlock(html, html.replace(/[A-Z]+/gu, letters => letters.toLowerCase()), tag);
  }
  // Each pattern starts at a fixed character and stops at the next '<' or '>', or matches greedily with nothing
  // after it, so every one runs in linear time.
  const text = html
    .replace(/<br\b[^<>]*>/giu, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/giu, '\n')
    .replace(/<[^<>]*>/gu, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? match;
      const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/[ \t\u00a0]+/gu, ' ');
  return text
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function modifiedBase64(units: number[]): string {
  const bytes = Buffer.alloc(units.length * 2);
  units.forEach((unit, index) => bytes.writeUInt16BE(unit, index * 2));
  return bytes.toString('base64').replace(/=+$/u, '').replace(/\//gu, ',');
}

/** IMAP folder names travel in modified UTF-7 (RFC 3501 §5.1.3). Scanned by index, so a run of '&' stays linear. */
export function decodeMailboxName(raw: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const shift = raw.indexOf('&', at);
    const end = shift < 0 ? -1 : raw.indexOf('-', shift);
    if (end < 0) return out + raw.slice(at);
    out += raw.slice(at, shift);
    const encoded = raw.slice(shift + 1, end);
    if (!encoded) out += '&';
    const bytes = Buffer.from(encoded.replace(/,/gu, '/'), 'base64');
    for (let index = 0; index + 1 < bytes.length; index += 2) out += String.fromCharCode(bytes.readUInt16BE(index));
    at = end + 1;
  }
}

export function encodeMailboxName(name: string): string {
  let out = '';
  let pending: number[] = [];
  const flush = () => {
    if (pending.length) out += `&${modifiedBase64(pending)}-`;
    pending = [];
  };
  for (let at = 0; at < name.length; at++) {
    const character = name[at] ?? '';
    if (PRINTABLE.test(character)) {
      flush();
      out += character === '&' ? '&-' : character;
    } else {
      pending.push(name.charCodeAt(at));
    }
  }
  flush();
  return out;
}
