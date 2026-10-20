import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  ConnectorError,
  markerComment,
  type ConnectorHttp,
  type ConnectorReceipt,
  type ConnectorWriteTool,
} from '../../framework/contract.js';
import { REPO_PARAMETER, repoPath } from './repo.js';

const TITLE_CHARACTERS = 256;
const BODY_CHARACTERS = 20_000;
const RECENT_ISSUES = 30;
const COMMENT_PAGE_SIZE = 100;
// A just-sent comment sits at the end of the thread; two pages leave room for comments posted after it.
const COMMENT_PAGES_SEARCHED = 2;

const BODY = Type.String({ minLength: 1, maxLength: BODY_CHARACTERS, description: '正文，支持 Markdown' });

function withMarker(body: string, marker: string): string {
  return `${body}\n\n${markerComment(marker)}`;
}

function hasMarker(value: unknown, marker: string): boolean {
  return asString(asRecord(value).body).includes(markerComment(marker));
}

// The write landed but the answer is unreadable: only a read-back can tell what was created.
function receipt(id: string, url: string): ConnectorReceipt {
  if (!id || !url) throw new ConnectorError('uncertain', '已发送，但没有收到可用的回执，需要核对');
  return { id, url };
}

function issueReceipt(value: unknown): ConnectorReceipt {
  const issue = asRecord(value);
  return receipt(asString(issue.number), asString(issue.html_url));
}

function commentReceipt(value: unknown): ConnectorReceipt {
  const comment = asRecord(value);
  return receipt(asString(comment.id), asString(comment.html_url));
}

const createIssueParameters = Type.Object({
  repo: REPO_PARAMETER,
  title: Type.String({ minLength: 1, maxLength: TITLE_CHARACTERS, description: 'issue 标题' }),
  body: BODY,
  labels: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: '要加的标签名，可省略' })),
});

const createIssue: ConnectorWriteTool<typeof createIssueParameters> = {
  name: 'github_create_issue',
  label: '创建 GitHub issue',
  description: '在仓库里创建一个 issue。先生成确认卡，用户确认后才发送。',
  effect: 'external_send',
  parameters: createIssueParameters,
  preview(args) {
    return { target: args.repo, title: args.title, body: args.body };
  },
  async send(args, { http, repo, marker }) {
    const body: Record<string, unknown> = { title: args.title, body: withMarker(args.body, marker) };
    if (args.labels && args.labels.length > 0) body.labels = args.labels;
    return issueReceipt(await http.sendJson('POST', `${repoPath(repo)}/issues`, body));
  },
  async reconcile(_args, { http, repo, marker }) {
    const query = { state: 'all', sort: 'created', direction: 'desc', per_page: RECENT_ISSUES };
    const issues = asArray(await http.getJson(`${repoPath(repo)}/issues`, query));
    const found = issues.find(issue => hasMarker(issue, marker));
    return found === undefined ? undefined : issueReceipt(found);
  },
};

async function findComment(http: ConnectorHttp, path: string, marker: string): Promise<ConnectorReceipt | undefined> {
  const total = asNumber(asRecord(await http.getJson(path)).comments) ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / COMMENT_PAGE_SIZE));
  const firstPage = Math.max(1, lastPage - COMMENT_PAGES_SEARCHED + 1);
  for (let page = lastPage; page >= firstPage; page -= 1) {
    const comments = asArray(await http.getJson(`${path}/comments`, { per_page: COMMENT_PAGE_SIZE, page }));
    const found = comments.find(comment => hasMarker(comment, marker));
    if (found !== undefined) return commentReceipt(found);
  }
  return undefined;
}

const commentIssueParameters = Type.Object({
  repo: REPO_PARAMETER,
  number: Type.Integer({ minimum: 1, description: '要评论的 issue 或拉取请求编号' }),
  body: BODY,
});

const commentIssue: ConnectorWriteTool<typeof commentIssueParameters> = {
  name: 'github_comment_issue',
  label: '评论 GitHub issue',
  description: '在 issue 或拉取请求下发表评论。先生成确认卡，用户确认后才发送。',
  effect: 'external_send',
  parameters: commentIssueParameters,
  preview(args) {
    return { target: `${args.repo} #${args.number}`, title: `评论 #${args.number}`, body: args.body };
  },
  async send(args, { http, repo, marker }) {
    const path = `${repoPath(repo)}/issues/${encodeURIComponent(String(args.number))}/comments`;
    return commentReceipt(await http.sendJson('POST', path, { body: withMarker(args.body, marker) }));
  },
  reconcile(args, { http, repo, marker }) {
    return findComment(http, `${repoPath(repo)}/issues/${encodeURIComponent(String(args.number))}`, marker);
  },
};

export const githubWriteTools: readonly ConnectorWriteTool[] = [createIssue, commentIssue];
