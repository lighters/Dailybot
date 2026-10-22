import { ConnectorError } from '../../framework/contract.js';

/**
 * Untagged IMAP responses as values: atoms, quoted strings and literals are strings holding the raw bytes as latin1
 * (Buffer.from(value, 'latin1') gives them back), NIL is null, parenthesised lists are arrays.
 */
export type ImapValue = string | null | ImapValue[];

// Real responses nest a few levels (BODYSTRUCTURE of a multipart in a multipart); a server sending more is broken.
const MAX_NESTING = 32;
// Responses whose remainder is human-readable text, which may hold unbalanced quotes or parentheses.
const TEXT_RESPONSES = new Set(['OK', 'NO', 'BAD', 'BYE', 'PREAUTH']);
const MALFORMED = '邮箱服务器的回复格式无法识别';

class Reader {
  at = 0;
  constructor(private text: string) {}

  done(): boolean {
    return this.at >= this.text.length;
  }

  private fail(): never {
    throw new ConnectorError('unavailable', MALFORMED);
  }

  skipLine(): void {
    const end = this.text.indexOf('\r\n', this.at);
    this.at = end < 0 ? this.text.length : end + 2;
  }

  /** The values on one response line, up to and including its CRLF. */
  line(): ImapValue[] {
    const values: ImapValue[] = [];
    for (;;) {
      while (this.text[this.at] === ' ') this.at++;
      if (this.done()) return values;
      if (this.text.startsWith('\r\n', this.at)) {
        this.at += 2;
        return values;
      }
      values.push(this.value(0));
    }
  }

  private value(depth: number): ImapValue {
    if (depth > MAX_NESTING) this.fail();
    const first = this.text[this.at];
    if (first === '(') return this.list(depth + 1);
    if (first === '"') return this.quoted();
    if (first === '{') return this.literal();
    const atom = this.atom();
    return atom.toUpperCase() === 'NIL' ? null : atom;
  }

  private list(depth: number): ImapValue[] {
    this.at++;
    const items: ImapValue[] = [];
    for (;;) {
      while (this.text[this.at] === ' ') this.at++;
      if (this.done() || this.text.startsWith('\r\n', this.at)) this.fail();
      if (this.text[this.at] === ')') {
        this.at++;
        return items;
      }
      items.push(this.value(depth));
    }
  }

  private quoted(): string {
    let out = '';
    for (this.at++; !this.done(); this.at++) {
      const character = this.text[this.at];
      if (character === '"') {
        this.at++;
        return out;
      }
      if (character === '\\') this.at++;
      out += this.text[this.at] ?? '';
    }
    return this.fail();
  }

  private literal(): string {
    const header = /^\{(\d+)\}\r\n/u.exec(this.text.slice(this.at, this.at + 24));
    if (!header) this.fail();
    const start = this.at + header[0].length;
    const end = start + Number(header[1]);
    if (end > this.text.length) this.fail();
    this.at = end;
    return this.text.slice(start, end);
  }

  /** An atom; a [section] inside it (BODY[HEADER.FIELDS (FROM)]) may hold spaces and parentheses. */
  private atom(): string {
    const start = this.at;
    let brackets = 0;
    for (; !this.done(); this.at++) {
      const character = this.text[this.at];
      // A section never spans lines, and a ']' without its '[' would make the atom swallow the rest of the reply.
      if (character === '\r' && brackets > 0) this.fail();
      if (character === '[') brackets++;
      else if (character === ']' && --brackets < 0) this.fail();
      else if (brackets === 0 && (character === ' ' || character === '(' || character === ')' || character === '\r')) break;
    }
    if (this.at === start || brackets !== 0) this.fail();
    return this.text.slice(start, this.at);
  }
}

/** Every data response (`* …`) except status lines, without the leading `*`. */
export function parseResponses(raw: Buffer): ImapValue[][] {
  const reader = new Reader(raw.toString('latin1'));
  const responses: ImapValue[][] = [];
  while (!reader.done()) {
    if (raw.toString('latin1', reader.at, reader.at + 2) !== '* ') {
      reader.skipLine();
      continue;
    }
    reader.at += 2;
    const peek = raw.toString('latin1', reader.at, reader.at + 8).split(/[ \r]/u)[0]?.toUpperCase() ?? '';
    if (TEXT_RESPONSES.has(peek)) {
      reader.skipLine();
      continue;
    }
    responses.push(reader.line());
  }
  return responses;
}

/** A quoted string for a value that came from the server (a folder name), never for the model's text. */
export function quoted(value: string): string {
  return `"${value.replace(/[\\"]/gu, match => `\\${match}`)}"`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** An IMAP date (22-Oct-2026) from YYYY-MM-DD, built from numbers so no model text reaches the command. */
export function imapDate(day: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (!match) return undefined;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, date));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== date) return undefined;
  return `${date}-${MONTHS[month - 1]}-${year}`;
}

/** A FETCH response's item list as name → value; names are upper-cased (`UID`, `BODY[1.1]<0>`). */
export function fetchItems(response: ImapValue[]): Map<string, ImapValue> {
  const items = new Map<string, ImapValue>();
  const verb = response[1];
  const list = typeof verb === 'string' && verb.toUpperCase() === 'FETCH' && Array.isArray(response[2]) ? response[2] : [];
  for (let at = 0; at + 1 < list.length; at += 2) {
    const name = list[at];
    if (typeof name === 'string') items.set(name.toUpperCase(), list[at + 1] ?? null);
  }
  return items;
}
