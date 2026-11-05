import type { ReactNode } from 'react';

// ASCII URL characters only, so Chinese text written right after an address is not swallowed by it.
const BARE_URL = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', "'", '"', '*']);
// A closing bracket the address did not open belongs to the sentence, e.g. "（https://…）" or "[https://…]".
const OPENERS: Record<string, string> = { ')': '(', ']': '[' };
// A host starts with a letter or digit, or "[" for an IPv6 address.
const HAS_HOST = /^https?:\/\/[A-Za-z0-9[]/i;

function webLink(key: string, href: string, label: string): ReactNode {
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

/**
 * Sentence punctuation and a closing bracket the address did not open stay outside the link. One backward pass
 * with the brackets counted once, because this runs on every render of a streaming reply.
 */
function trimUrl(candidate: string): string {
  const counts = new Map<string, number>();
  for (const character of candidate) counts.set(character, (counts.get(character) ?? 0) + 1);
  let end = candidate.length;
  while (end > 0) {
    const last = candidate[end - 1] ?? '';
    const opener = OPENERS[last];
    const unmatched = opener !== undefined && (counts.get(last) ?? 0) > (counts.get(opener) ?? 0);
    if (!TRAILING_PUNCTUATION.has(last) && !unmatched) break;
    if (unmatched) counts.set(last, (counts.get(last) ?? 0) - 1);
    end -= 1;
  }
  return candidate.slice(0, end);
}

/** Pasted http(s) addresses become links; everything else stays plain text. */
function autolink(text: string, key: number): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(BARE_URL)) {
    const url = trimUrl(match[0]);
    if (!HAS_HOST.test(url)) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(webLink(`${key}-${match.index}`, url, url));
    last = match.index + url.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

// React escapes all text. Links only accept web/mail protocols, never raw HTML.
function inline(text: string): ReactNode[] {
  const tokens = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^\s)]+\))/g);
  return tokens.flatMap((token, i) => {
    if (token.startsWith('**') && token.endsWith('**')) return <strong key={i}>{token.slice(2, -2)}</strong>;
    if (token.startsWith('`') && token.endsWith('`')) return <code key={i}>{token.slice(1, -1)}</code>;
    const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link && /^(https?:\/\/|mailto:)/i.test(link[2])) return webLink(String(i), link[2], link[1]);
    // A Markdown link to a refused protocol stays as written rather than linking a mix of its label and target.
    if (link) return token;
    return autolink(token, i);
  });
}

function tableCells(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let code = false;
  const value = line.trim();
  for (let i = 0; i < value.length; i++) {
    const character = value[i];
    if (character === '\\' && i + 1 < value.length) {
      const next = value[i + 1];
      if (next === '|') {
        cell += '|';
        i++;
        continue;
      }
      if (next === '\\' || next === '`') {
        cell += character + next;
        i++;
        continue;
      }
    }
    if (character === '`') code = !code;
    if (character === '|' && !code) {
      cells.push(cell.trim());
      cell = '';
    } else cell += character;
  }
  cells.push(cell.trim());
  if (value.startsWith('|') && cells[0] === '') cells.shift();
  if (value.endsWith('|') && cells.at(-1) === '') cells.pop();
  return cells;
}

function tableAlignment(cell: string): 'left' | 'center' | 'right' | undefined {
  return cell.startsWith(':') ? (cell.endsWith(':') ? 'center' : 'left') : cell.endsWith(':') ? 'right' : undefined;
}

function tableBodyLine(line: string): boolean {
  return line.includes('|') && !/^\s*(?:```|#{1,6}\s|>\s?|[-*]\s|\d+\.\s)/.test(line);
}

export function documentSections(content: string): { line: number; level: number; title: string }[] {
  const sections: { line: number; level: number; title: string }[] = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let fence: string | undefined;
  for (let line = 0; line < lines.length; line++) {
    const marker = lines[line].match(/^ {0,3}(`{3,}|~{3,})/u)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = lines[line].match(/^(#{1,3})\s+(.+)/u);
    if (heading) sections.push({ line, level: heading[1].length, title: heading[2].replace(/[*`]/gu, '') });
  }
  return sections.filter(section => section.level > 1);
}

export function MessageContent({ content, documentId, trailing, showContents = true }: {
  content: string; documentId?: string; trailing?: ReactNode; showContents?: boolean;
}) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  const sections = documentId ? documentSections(content) : [];
  for (let i = 0; i < lines.length; i++) {
    if (documentId && showContents && sections[0]?.line === i) {
      blocks.push(
        <details className="page-contents" open key="contents">
          <summary>On this page</summary>
          <nav aria-label="文档目录">
            {sections.map(section => (
              <a
                key={section.line} href={`#${documentId}-${section.line}`} data-level={section.level}
                onClick={event => {
                  event.preventDefault();
                  const target = document.getElementById(`${documentId}-${section.line}`);
                  target?.scrollIntoView({ block: 'start', behavior: 'instant' });
                  target?.focus({ preventScroll: true });
                }}
              >{section.title}</a>
            ))}
          </nav>
        </details>,
      );
    }
    const line = lines[i];
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/u);
    if (fence) {
      const code: string[] = [];
      const language = fence[2].trim();
      while (++i < lines.length) {
        const close = lines[i].match(/^ {0,3}(`+|~+)\s*$/u)?.[1];
        if (close && close[0] === fence[1][0] && close.length >= fence[1].length) break;
        code.push(lines[i]);
      }
      blocks.push(
        <pre key={i}>
          <code data-language={language}>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,3})\s+(.+)/);
    if (heading) {
      blocks.push(
        <h3
          className={`markdown-heading level-${heading[1].length}`} key={i}
          id={documentId ? `${documentId}-${i}` : undefined} tabIndex={documentId ? -1 : undefined}
        >
          {inline(heading[2])}
        </h3>,
      );
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length) {
      const headers = tableCells(line);
      const separators = tableCells(lines[i + 1]);
      if (headers.length && separators.length === headers.length && separators.every(cell => /^:?-{3,}:?$/.test(cell))) {
        const start = i;
        const rows: string[][] = [];
        const alignments = separators.map(tableAlignment);
        i += 2;
        while (i < lines.length && lines[i].trim() && tableBodyLine(lines[i])) {
          rows.push(tableCells(lines[i]));
          i++;
        }
        i--;
        blocks.push(
          <div className="markdown-table-scroll" role="region" aria-label="表格，可横向滚动" tabIndex={0} key={start}>
            <table style={documentId ? undefined : { minWidth: Math.max(320, headers.length * 140) }}>
              <thead>
                <tr>
                  {headers.map((header, column) => (
                    <th scope="col" style={{ textAlign: alignments[column] }} key={column}>
                      {inline(header)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {headers.map((_, column) => (
                      <td style={{ textAlign: alignments[column] }} key={column}>
                        {inline(row[column] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: ReactNode[] = [];
      const start = i;
      while (i < lines.length && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/).test(lines[i])) {
        let item = lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, '');
        const check = item.match(/^\[([ xX])\]\s*(.*)/);
        if (check) {
          item = check[2];
          items.push(
            <li className="markdown-check" key={i}>
              <span
                className={`check-box ${check[1].toLowerCase() === 'x' ? 'checked' : ''}`}
                aria-label={check[1].toLowerCase() === 'x' ? '已完成' : '待完成'}
              >
                {check[1].toLowerCase() === 'x' ? '✓' : ''}
              </span>
              <span>{inline(item)}</span>
            </li>,
          );
        } else items.push(<li key={i}>{inline(item)}</li>);
        i++;
      }
      i--;
      blocks.push(ordered ? <ol key={start}>{items}</ol> : <ul key={start}>{items}</ul>);
      continue;
    }
    if (/^>\s?/.test(line)) {
      blocks.push(<blockquote key={i}>{inline(line.replace(/^>\s?/, ''))}</blockquote>);
      continue;
    }
    const lastParagraph = !lines.slice(i + 1).some(next => next.trim());
    blocks.push(<p key={i}>{inline(line)}{lastParagraph && trailing ? <> {trailing}</> : null}</p>);
  }
  return <div className="markdown-content">{blocks}</div>;
}
