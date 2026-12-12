import { APP_RESOURCE_LIMIT } from './app-source.js';
import { MESSAGE_MAX } from './domain.js';

/** A pasted link or id to check (checkResource); longer input is refused before any request. */
export const RESOURCE_INPUT_CHARACTERS = 500;
export const GITEE_WEB = 'https://gitee.com';

/** A local suggestion only. The connector still verifies the resource and the user chooses whether to grant it. */
export type WorkLink = {
  connectorId: 'gitee' | 'wecom' | 'feishu';
  resource: string;
  url: string;
  kind: 'repo' | 'issue' | 'pr' | 'doc' | 'sheet' | 'chat';
  domain?: 'feishu.cn' | 'larksuite.com';
};

export function giteeRepoParts(repo: string) {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(repo);
  if (!match || match.slice(1).some(part => /^\.+$/u.test(part))) return;
  return { owner: match[1], name: match[2] };
}

// Match the original path before any URL parser can collapse dot segments or turn a backslash into a slash.
const REPO_LINK = /^https:\/\/gitee\.com\/([^/?#]+\/[^/?#]+)(\/(?:issues\/I[A-Z0-9]+|pulls\/[1-9]\d*))?\/?(?:[?#]\S*)?$/u;

export function giteeLink(input: string): WorkLink | undefined {
  const match = REPO_LINK.exec(input);
  if (!match || (match[2] && match[1].endsWith('.git'))) return;
  const resource = match[1].replace(/\.git$/u, '');
  if (!giteeRepoParts(resource)) return;
  const suffix = match[2] ?? '';
  const kind = !suffix ? 'repo' : suffix.startsWith('/issues/') ? 'issue' : 'pr';
  return { connectorId: 'gitee', resource, kind, url: `${GITEE_WEB}/${resource}${suffix}` };
}

/** Recognize only official online-document paths and discard any sharing code or location. */
export function wecomPageLink(value: unknown) {
  if (typeof value !== 'string') return;
  const link = /^https:\/\/doc\.weixin\.qq\.com\/(doc|sheet)\/([A-Za-z0-9][A-Za-z0-9_-]*)\/?(?:[?#]\S*)?$/u.exec(value);
  if (!link) return;
  const kind = link[1] === 'doc' ? 'doc' : 'sheet';
  const docid = link[2];
  return { kind, docid, url: `https://doc.weixin.qq.com/${kind}/${docid}` } as const;
}

// Smart pages (a1/b1) and smart sheets (s3) have separate APIs.
export function wecomPageId(docid: unknown): string | undefined {
  if (typeof docid !== 'string' || !/^(?!(?:a1|b1|s3)_)[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(docid)) return;
  const id = `page:${docid}`;
  return id.length <= APP_RESOURCE_LIMIT ? id : undefined;
}

export function feishuDocxToken(path: string) {
  return /^\/docx\/([A-Za-z0-9]{27})\/?$/u.exec(path)?.[1];
}

function feishuLink(input: string): WorkLink | undefined {
  const match = /^https:\/\/([A-Za-z0-9.-]+)(\/[^?#]*)(?:[?#]\S*)?$/u.exec(input);
  if (!match) return;
  const host = match[1].toLowerCase();
  const token = feishuDocxToken(match[2]);
  if (!token || host.length > 253 || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))) return;
  const domain = (['feishu.cn', 'larksuite.com'] as const).find(name => host === name || host.endsWith('.' + name));
  if (domain) return { connectorId: 'feishu', resource: `page:${token}`, kind: 'doc', domain, url: `https://${host}/docx/${token}` };
}

// A Chinese introduction can run straight into the URL. Do not extract a destination from a larger URL or identifier.
const PREFIX = /(?:[\p{Script=Han}]:?|[\s，。！？：；、（【「『〈《“‘"'`*<([,;!])$/u;
const BOUNDARY = /[\s，。！？：；、（）【】「」『』〈〉《》“”‘’"'`<>\])]/u;

function singleLink(text: string) {
  if (text.length > MESSAGE_MAX) return;
  const start = text.indexOf('https://');
  if (start < 0 || text.indexOf('//') !== start + 6 || text.indexOf('//', start + 8) !== -1) return;
  if (start > 0 && !PREFIX.test(text.slice(0, start))) return;
  const tail = text.slice(start);
  const stop = tail.search(BOUNDARY);
  let end = stop < 0 ? tail.length : stop;
  if (end > RESOURCE_INPUT_CHARACTERS) return;
  // Never take a Markdown label for its destination or allow a closing quote to hide part of a path.
  if (/^(?:\]\(|[\])>"'`]\.*[\w/\\%?#@+&=-])/u.test(tail.slice(end))) return;
  while (/[.,;:!*]/u.test(tail[end - 1])) {
    if (tail[end - 1] === '.' && tail[end - 2] === '/') return;
    end--;
  }
  return tail.slice(0, end);
}

/** Never use the draft, a query or a fragment as a suggested link. Only reconstruct known, unambiguous targets. */
export function workLink(text: string): WorkLink | undefined {
  const input = singleLink(text);
  if (!input) return;
  const repo = giteeLink(input);
  // A second .git suffix would change the repository when the normalized URL was checked again.
  if (repo) return repo.resource.length <= APP_RESOURCE_LIMIT && !repo.resource.endsWith('.git') ? repo : undefined;
  const file = wecomPageLink(input);
  if (file) {
    const resource = wecomPageId(file.docid);
    if (resource) return { connectorId: 'wecom', resource, kind: file.kind, url: file.url };
    return;
  }
  return feishuLink(input);
}
