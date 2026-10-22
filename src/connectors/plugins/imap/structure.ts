import { clip } from '../../framework/contract.js';
import type { ImapValue } from './protocol.js';
import { decodeHeaderWords, decodeUnlabelled } from './encoding.js';

/** A header value or attachment name is cut to this many characters. */
export const MAIL_HEADER_CHARACTERS = 300;

export interface TextPart {
  /** The FETCH section: TEXT for a single-part message, otherwise the part number (1.1). */
  section: string;
  html: boolean;
  charset: string | undefined;
  encoding: string;
  /** Encoded size in bytes, as the server reports it. */
  size: number;
}

export interface MessageParts {
  text: TextPart | undefined;
  attachments: string[];
}

const DEFAULT_ATTACHMENT = '未命名附件';

function upper(value: ImapValue | undefined): string {
  return typeof value === 'string' ? value.toUpperCase() : '';
}

function parameters(value: ImapValue | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!Array.isArray(value)) return result;
  for (let at = 0; at + 1 < value.length; at += 2) {
    const key = value[at];
    const item = value[at + 1];
    if (typeof key === 'string' && typeof item === 'string') result.set(key.toUpperCase(), item);
  }
  return result;
}

/** Content-Disposition sits at a type-dependent position among the extension fields; it is the list led by a disposition. */
function disposition(part: ImapValue[]): { kind: string; filename: string | undefined } | undefined {
  for (const field of part.slice(7)) {
    if (Array.isArray(field) && typeof field[0] === 'string' && /^(ATTACHMENT|INLINE)$/iu.test(field[0])) {
      return { kind: field[0].toUpperCase(), filename: parameters(field[1]).get('FILENAME') };
    }
  }
  return undefined;
}

function readableName(raw: string): string {
  return clip(decodeHeaderWords(decodeUnlabelled(Buffer.from(raw, 'latin1'))), MAIL_HEADER_CHARACTERS)[0];
}

/**
 * The part to show (the first text/plain that is not an attachment, else the first text/html) and the names of the
 * attachments. Attached messages (message/rfc822) are listed as attachments, not opened.
 */
export function messageParts(structure: ImapValue | undefined): MessageParts {
  const found: MessageParts = { text: undefined, attachments: [] };
  let html: TextPart | undefined;
  const visit = (node: ImapValue[], path: string[]) => {
    if (Array.isArray(node[0])) {
      // The children come first; the subtype and extension lists (parameters are a list too) follow them.
      for (let index = 0; Array.isArray(node[index]); index++) {
        const child = node[index];
        if (Array.isArray(child)) visit(child, [...path, String(index + 1)]);
      }
      return;
    }
    const type = upper(node[0]);
    const subtype = upper(node[1]);
    const params = parameters(node[2]);
    const shown = disposition(node);
    const name = shown?.filename ?? params.get('NAME');
    const isText = type === 'TEXT' && (subtype === 'PLAIN' || subtype === 'HTML');
    if (isText && shown?.kind !== 'ATTACHMENT' && !name) {
      const part: TextPart = {
        section: path.length ? path.join('.') : 'TEXT',
        html: subtype === 'HTML',
        charset: params.get('CHARSET'),
        encoding: typeof node[5] === 'string' ? node[5] : '7BIT',
        size: Number(node[6]) || 0,
      };
      if (!part.html) found.text ??= part;
      else html ??= part;
      return;
    }
    found.attachments.push(name ? readableName(name) : DEFAULT_ATTACHMENT);
  };
  if (Array.isArray(structure)) visit(structure, []);
  found.text ??= html;
  return found;
}
