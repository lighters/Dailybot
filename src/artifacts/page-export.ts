import { pageNotices, pageVersionLabel } from '../contracts/page-facts.js';
import type { PageDetail } from '../contracts/pages.js';

function escaped(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function safeUrl(value: string): boolean {
  if (!/^(https?:\/\/|mailto:)/i.test(value) || /[\s\u0000-\u001f\u007f]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'mailto:' ? Boolean(url.pathname) : Boolean(url.hostname);
  } catch {
    return false;
  }
}

function anchor(href: string, label: string): string {
  return `<a href="${escaped(href)}" target="_blank" rel="noopener noreferrer">${escaped(label)}</a>`;
}

/** Match delimiters by run length so a shorter backtick inside code remains literal. */
function codeSpan(text: string, start: number): { end: number; content: string } | undefined {
  const marker = text.slice(start).match(/^`+/)?.[0];
  if (!marker) return undefined;
  let position = start + marker.length;
  while (position < text.length) {
    const next = text.indexOf('`', position);
    if (next < 0) return undefined;
    const run = text.slice(next).match(/^`+/)![0];
    if (run.length === marker.length) {
      return { end: next + run.length, content: text.slice(start + marker.length, next) };
    }
    position = next + run.length;
  }
  return undefined;
}

function markdownLink(text: string, start: number): { end: number; label: string; href: string } | undefined {
  let depth = 1;
  let labelEnd = start + 1;
  for (; labelEnd < text.length; labelEnd++) {
    if (text[labelEnd] === '\\') { labelEnd++; continue; }
    if (text[labelEnd] === '[') depth++;
    if (text[labelEnd] === ']' && --depth === 0) break;
  }
  if (text.slice(labelEnd, labelEnd + 2) !== '](') return undefined;
  depth = 1;
  let end = labelEnd + 2;
  for (; end < text.length; end++) {
    if (text[end] === '\\') { end++; continue; }
    if (text[end] === '(') depth++;
    if (text[end] === ')' && --depth === 0) break;
  }
  if (depth !== 0) return undefined;
  return { end: end + 1, label: text.slice(start + 1, labelEnd), href: text.slice(labelEnd + 2, end) };
}

/** A bounded Markdown subset, not HTML sanitization: only fixed tags and escaped text are ever emitted. */
function inline(text: string): string {
  let html = '';
  for (let i = 0; i < text.length;) {
    const character = text[i];
    if (character === '\\' && /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.test(text[i + 1] ?? '')) {
      html += escaped(text[i + 1]);
      i += 2;
      continue;
    }
    if (character === '`') {
      const span = codeSpan(text, i);
      if (span) {
        html += `<code>${escaped(span.content)}</code>`;
        i = span.end;
        continue;
      }
    }
    // Images stay literal: exports never fetch model-selected remote resources.
    const image = character === '!' && text[i + 1] === '[';
    if (character === '[' || image) {
      const link = markdownLink(text, image ? i + 1 : i);
      if (link) {
        html += !image && safeUrl(link.href) ? anchor(link.href, link.label) : escaped(text.slice(i, link.end));
        i = link.end;
        continue;
      }
    }
    if (/^https?:\/\//i.test(text.slice(i, i + 8))) {
      const candidate = text.slice(i).match(/^https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i)?.[0];
      if (candidate) {
        let url = candidate.replace(/[.,;:!?'"*]+$/, '');
        for (const [close, open] of [[')', '('], [']', '[']]) {
          while (url.endsWith(close) && url.split(close).length > url.split(open).length) url = url.slice(0, -1);
        }
        if (safeUrl(url)) {
          html += anchor(url, url);
          i += url.length;
          continue;
        }
      }
    }
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        html += `<strong>${escaped(text.slice(i + 2, end))}</strong>`;
        i = end + 2;
        continue;
      }
    }
    html += escaped(character);
    i++;
  }
  return html;
}

/** A pipe inside an escaped sequence or a matched code span is cell content, not a separator. */
function tableCells(line: string): string[] {
  const value = line.trim();
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) {
      cell += value[i] + value[++i];
      continue;
    }
    if (value[i] === '`') {
      const span = codeSpan(value, i);
      if (span) {
        cell += value.slice(i, span.end);
        i = span.end - 1;
        continue;
      }
    }
    if (value[i] === '|') { cells.push(cell.trim()); cell = ''; }
    else cell += value[i];
  }
  cells.push(cell.trim());
  if (value.startsWith('|') && cells[0] === '') cells.shift();
  if (value.endsWith('|') && cells.at(-1) === '') cells.pop();
  return cells;
}

function tableSeparators(header: string, next: string): string[] | undefined {
  if (!header.includes('|')) return undefined;
  const cells = tableCells(next);
  return cells.length === tableCells(header).length && cells.every(cell => /^:?-{3,}:?$/.test(cell)) ? cells : undefined;
}

function cellHtml(value: string, separator: string | undefined, heading = false): string {
  const alignment = separator?.startsWith(':') ? (separator.endsWith(':') ? 'center' : 'left')
    : separator?.endsWith(':') ? 'right' : undefined;
  const style = alignment ? ` style="text-align:${alignment}"` : '';
  const tag = heading ? 'th' : 'td';
  return `<${tag}${heading ? ' scope="col"' : ''}${style}>${inline(value)}</${tag}>`;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.+)$/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/;
const QUOTE = /^ {0,3}>\s?/;

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  return !line.trim() || FENCE.test(line) || HEADING.test(line) || LIST.test(line) || QUOTE.test(line)
    || Boolean(tableSeparators(line, lines[index + 1] ?? ''));
}

function markdownHtml(content: string): string {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = line.match(FENCE);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length) {
        const close = lines[i].match(/^ {0,3}(`+|~+)\s*$/);
        if (close && close[1][0] === fence[1][0] && close[1].length >= fence[1].length) { i++; break; }
        code.push(lines[i++]);
      }
      blocks.push(`<pre><code data-language="${escaped(fence[2].trim())}">${escaped(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      blocks.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
      i++;
      continue;
    }
    const separators = tableSeparators(line, lines[i + 1] ?? '');
    if (separators) {
      const headers = tableCells(line);
      const rows: string[] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && !startsBlock(lines, i)) {
        const cells = tableCells(lines[i++]);
        const width = Math.max(headers.length, cells.length);
        rows.push('<tr>' + Array.from({ length: width }, (_, col) => cellHtml(cells[col] ?? '', separators[col])).join('') + '</tr>');
      }
      const head = headers.map((value, col) => cellHtml(value, separators[col], true)).join('');
      blocks.push(`<div class="table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }
    const list = line.match(LIST);
    if (list) {
      const ordered = /^\d/.test(list[2]);
      const tag = ordered ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < lines.length) {
        const item = lines[i].match(LIST);
        if (!item || /^\d/.test(item[2]) !== ordered) break;
        items.push(`<li>${inline(item[3])}</li>`);
        i++;
      }
      blocks.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }
    if (QUOTE.test(line)) {
      blocks.push(`<blockquote>${inline(line.replace(QUOTE, ''))}</blockquote>`);
      i++;
      continue;
    }
    const paragraph = [line];
    i++;
    while (i < lines.length && !startsBlock(lines, i)) paragraph.push(lines[i++]);
    blocks.push(`<p>${paragraph.map(inline).join('\n')}</p>`);
  }
  return blocks.join('\n');
}

/** Render only the selected immutable body; no model HTML, scripts or external resources are executed. */
export function pageHtml(detail: PageDetail): string {
  const labels = [
    pageVersionLabel(detail.deliverable.version),
    ...pageNotices({ simulated: detail.simulated, truncated: detail.truncated ?? detail.deliverable.truncated }),
  ];
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    + `<title>${escaped(detail.deliverable.title)}</title>`
    + '<style>body{font:16px/1.75 system-ui;max-width:880px;margin:40px auto;padding:0 24px;overflow-wrap:anywhere}'
    + 'pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:16px}'
    + 'h1,h2,h3,h4,h5,h6{line-height:1.3}.table-scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}'
    + 'th,td{border:1px solid #ccc;padding:8px 12px}p{white-space:pre-wrap}'
    + 'blockquote{border-left:3px solid #ccc;margin-left:0;padding-left:16px}@media print{body{margin:0}}</style>'
    + `</head><body><h1>${escaped(detail.deliverable.title)}</h1><p>${labels.join(' · ')}</p>`
    + `<article>${markdownHtml(detail.content)}</article></body></html>`;
}
