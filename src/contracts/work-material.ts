import { LIBRARY_NOTE_CHARACTERS } from './library-context.js';
import { withoutFencedCode } from './markdown-lines.js';
import { giteeRepoParts, GITEE_WEB, RESOURCE_INPUT_CHARACTERS, singleLink, workLink, type WorkLink } from './work-link.js';

export type GiteeFile = { kind: 'article'; connectorId: 'gitee'; url: string; resource: string; path: string; ref: string };
type ArticleLink = { kind: 'article'; connectorId: 'wecom' | 'feishu'; url: string } | GiteeFile;
export type MaterialLink = WorkLink | ArticleLink;
export interface PublicMaterial {
  url: string;
  title: string;
  body: string;
  capturedAt: string;
  truncated: boolean;
  guest?: boolean;
  updatedAt?: string;
  state?: string;
}

export const MATERIAL_TEXT_LIMIT = 10000;
export const MATERIAL_NAME_LIMIT = 80;
const MANUAL = '手动摘录（用户提供，未自动核对原文）';
const SNAPSHOT = '公开快照（只反映读取时的内容）';
const GUEST = '仅摘录访客可见的文字，未覆盖全文、图片和表格。';
const CUT = '正文已截断，未覆盖全文。';
const SECTION = '仅含用户选择的章节，其他章节未附带。';

/** A plain-text note can only narrow a check. Never use its labels to assert an authenticated or live read. */
export function materialScope(content: string) {
  const header = content.split('\n\n', 1)[0].split('\n');
  if (header[0] === MANUAL) return { scope: '手动摘录', partial: true } as const;
  if (header[0] !== SNAPSHOT) return;
  if (header.includes(GUEST)) return { scope: '访客摘录', partial: true } as const;
  if (header.includes(SECTION)) return { scope: '公开章节', partial: header.includes(CUT) } as const;
  return { scope: '公开快照', partial: header.includes(CUT) } as const;
}

// Some web pages contain stray control bytes in otherwise valid text. Preview exactly what can become a .txt attachment.
export function materialText(value: string) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu, ' ').trim();
}

/** Only a single text file with an unambiguous branch or full commit. Never use a supplied raw or download URL. */
function giteeFile(url: string): GiteeFile | undefined {
  const match = /^https:\/\/gitee\.com\/([^/]+\/[^/]+)\/blob\/(main|master|[a-f0-9]{40})\/(.+\.md)$/iu.exec(url);
  if (!match || !giteeRepoParts(match[1]) || match[1].endsWith('.git')) return;
  const [, resource, ref, suffix] = match;
  try {
    const parts = suffix.split('/').map(part => decodeURIComponent(part));
    if (parts.some(part => !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) || part.endsWith(' '))) return;
    const canonical = GITEE_WEB + '/' + resource + '/blob/' + ref + '/' + parts.map(encodeURIComponent).join('/');
    if (canonical.length <= RESOURCE_INPUT_CHARACTERS) {
      return { kind: 'article', connectorId: 'gitee', url: canonical, resource, ref, path: parts.join('/') };
    }
  } catch { /* Invalid encoding. */ }
}

// These public pages and files must never turn into an application grant.
export function articleLink(text: string): ArticleLink | undefined {
  const url = singleLink(text)?.split(/[?#]/u)[0];
  if (!url) return;
  if (url.startsWith(GITEE_WEB + '/')) return giteeFile(url);
  if (/^https:\/\/work\.weixin\.qq\.com\/nl\/index\/[a-zA-Z0-9_-]+$/u.test(url)) {
    return { kind: 'article', connectorId: 'wecom', url };
  }
  const prefix = 'https://www.feishu.cn/hc/zh-CN/articles/';
  if (!url.startsWith(prefix)) return;
  try {
    const slug = decodeURIComponent(url.slice(prefix.length));
    if (/^\d+(?:-[\p{L}\p{N}._-]+)?$/u.test(slug)) {
      const canonical = prefix + encodeURIComponent(slug);
      if (canonical.length <= RESOURCE_INPUT_CHARACTERS) return { kind: 'article', connectorId: 'feishu', url: canonical };
    }
  } catch { /* Invalid URL encoding cannot identify an article. */ }
}

export function canPreview(link: MaterialLink) {
  return link.kind === 'article' || link.kind === 'pr' || link.kind === 'issue'
    || (link.domain === 'feishu.cn' && (link.kind === 'doc' || link.kind === 'wiki'));
}

/** Select whole level-two sections outside fenced code. Only allow selection when the complete file was read. */
export function materialSections(record: PublicMaterial) {
  if (record.truncated || giteeFile(record.url)?.url !== record.url) return [];
  const sections: { title: string; body: string }[] = [];
  const lines = record.body.split(/\r?\n/u);
  const visible = withoutFencedCode(record.body).split(/\r?\n/u);
  let start = -1;
  let title = '';
  const finish = (end: number) => {
    if (start !== -1) sections.push({ title, body: lines.slice(start, end).join('\n').trim() });
    start = -1;
  };
  for (const [index, line] of visible.entries()) {
    const heading = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/u.exec(line);
    if (heading) {
      finish(index);
      title = heading[2]?.trim() ?? '';
      if (heading[1] === '##' && title) start = index;
    } else if (/^ {0,3}(?:=+|-+)[ \t]*$/u.test(line) && visible[index - 1]?.trim() && index - 1 !== start) {
      finish(index - 1);
      title = visible[index - 1].trim();
      if (line.trimStart().startsWith('-')) start = index - 1;
    }
  }
  finish(lines.length);
  return sections;
}

/** Replace exactly the link that the user reviewed, including any share parameters. */
export function materialDraft(text: string, link: MaterialLink, name: string) {
  const raw = singleLink(text);
  if (!raw || (workLink(text) ?? articleLink(text))?.url !== link.url) return;
  const ref = '附件《' + name + '》';
  return text.trim() === raw
    ? '请概括' + ref + '的要点，列出需要跟进的事项并注明出处。'
    : text.replace(raw, () => ref);
}

/** Plain text through the normal attachment path. Never a receipt for a connected app read. */
export function workMaterial(link: MaterialLink, name: string, value: string | PublicMaterial, section?: number) {
  const title = name.trim().replace(/[/\\\u0000-\u001F\u007F-\u009F]/gu, ' ');
  if (!title.trim() || title.length > MATERIAL_NAME_LIMIT) throw new Error('请填写 1–80 字的资料名称。');
  const manual = typeof value === 'string';
  if (!manual && (value.url !== link.url || !canPreview(link)
    || (link.kind !== 'article' && link.connectorId === 'feishu' && !value.guest))) {
    throw new Error('链接有变化，请重新核对。');
  }
  const selected = !manual && section !== undefined ? materialSections(value)[section] : undefined;
  if (section !== undefined && !selected) throw new Error('请重新选择章节。');
  const body = manual ? materialText(value) : selected?.body ?? value.body;
  if (manual && !body) throw new Error('请粘贴可使用的原文。');
  if (body.length > MATERIAL_TEXT_LIMIT) throw new Error('内容超过 10,000 字，请摘选需要的部分。');
  const header = [
    manual ? MANUAL : SNAPSHOT,
    '来源 ' + link.url,
  ];
  if (!manual) {
    header.push('读取时间 ' + value.capturedAt, '标题 ' + value.title.replace(/[\n\r]+/gu, ' '));
    if (value.state) header.push('状态 ' + value.state + '（不含评论和代码差异）');
    if (value.updatedAt) header.push('更新时间 ' + value.updatedAt);
    if (selected) header.push(SECTION);
    if (value.guest) header.push(GUEST);
    else if (value.truncated) header.push(CUT);
  }
  const content = header.join('\n') + '\n\n' + (body || '（原条目无描述）');
  if (content.length > LIBRARY_NOTE_CHARACTERS) throw new Error('资料过长，请摘选需要的部分。');
  return { fileName: title + '.txt', content };
}
