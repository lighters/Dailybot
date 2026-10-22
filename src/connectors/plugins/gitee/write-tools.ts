import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asRecord,
  asString,
  ConnectorError,
  type ConnectorHttp,
  type ConnectorReceipt,
  type ConnectorWriteTool,
  markerComment,
  type QueryValue,
} from '../../framework/contract.js';
import { GITEE_WEB, ISSUE_NUMBER_PARAMETER, login, REPO_PARAMETER, repoPath } from './shared.js';

const TITLE_MAX_CHARACTERS = 256;
const BODY_MAX_CHARACTERS = 20_000;
/** Gitee's per_page maximum; reconcile reads at most RECONCILE_PAGES of them before giving up. */
const RECONCILE_PAGE_SIZE = 100;
const RECONCILE_PAGES = 3;
const NO_RECEIPT = '已发送，但没有收到可用的回执，需要核对';

function withMarker(body: string, marker: string): string {
  return `${body}\n\n${markerComment(marker)}`;
}

// `since` comes from our clock but Gitee filters and stamps with its own; a margin keeps a host running ahead from
// filtering out the very item it is looking for and calling it absent.
const CLOCK_SKEW_MS = 5 * 60_000;

function withMargin(since: string): string {
  return new Date(Date.parse(since) - CLOCK_SKEW_MS).toISOString();
}

/**
 * Pages through a newest-created-first listing looking for the marker. 'absent' needs proof that everything created
 * since `since` was seen: the listing ended, or its oldest entry predates `since`. Anything else stays unknown.
 */
async function scan(
  http: ConnectorHttp,
  path: string,
  query: Record<string, QueryValue>,
  marker: string,
  since: string
): Promise<Record<string, unknown> | 'absent' | undefined> {
  const needle = markerComment(marker);
  const sent = Date.parse(since);
  for (let page = 1; page <= RECONCILE_PAGES; page += 1) {
    const entries = asArray(await http.getJson(path, { ...query, page, per_page: RECONCILE_PAGE_SIZE })).map(asRecord);
    const found = entries.find(entry => asString(entry.body).includes(needle));
    if (found) return found;
    if (entries.length < RECONCILE_PAGE_SIZE) return 'absent';
    const oldest = Date.parse(asString(entries[entries.length - 1].created_at));
    if (oldest < sent) return 'absent';
  }
  return undefined;
}

function issueReceipt(issue: Record<string, unknown>): ConnectorReceipt {
  const id = asString(issue.number);
  const url = asString(issue.html_url);
  if (!id || !url) throw new ConnectorError('uncertain', NO_RECEIPT);
  return { id, url };
}

// Gitee comment bodies have no html_url; the issue page anchors each comment as #note_<id>.
function commentReceipt(repo: string, number: string, comment: Record<string, unknown>): ConnectorReceipt {
  const id = asString(comment.id);
  if (!id) throw new ConnectorError('uncertain', NO_RECEIPT);
  const { owner, name } = repoPath(repo);
  const issue = `${GITEE_WEB}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${encodeURIComponent(number)}`;
  return { id, url: `${issue}#note_${id}` };
}

const CREATE_ISSUE = Type.Object({
  repo: REPO_PARAMETER,
  title: Type.String({ minLength: 1, maxLength: TITLE_MAX_CHARACTERS, description: 'Issue 标题' }),
  body: Type.String({ maxLength: BODY_MAX_CHARACTERS, description: 'Issue 正文，支持 Markdown' }),
  labels: Type.Optional(Type.Array(Type.String(), { description: '标签名，可选' })),
});

const createIssue: ConnectorWriteTool<typeof CREATE_ISSUE> = {
  name: 'gitee_create_issue',
  label: '新建 Gitee Issue',
  description: '在 Gitee 仓库新建一个 Issue。不会直接发送：先生成确认卡，用户确认后才创建',
  effect: 'external_send',
  editable: 'body',
  parameters: CREATE_ISSUE,
  preview(args) {
    const preview = { target: args.repo, title: args.title, body: args.body };
    return args.labels && args.labels.length > 0 ? { ...preview, details: [`标签：${args.labels.join('、')}`] } : preview;
  },
  async send(args, { http, repo, marker }) {
    const { owner, name } = repoPath(repo);
    // v5 creates issues under the owner and takes the repository as a body field.
    const created = await http.sendJson('POST', `/repos/${encodeURIComponent(owner)}/issues`, {
      repo: name,
      title: args.title,
      body: withMarker(args.body, marker),
      labels: args.labels && args.labels.length > 0 ? args.labels.join(',') : undefined,
    });
    return issueReceipt(asRecord(created));
  },
  async reconcile(_args, { http, repo, marker, since }) {
    const path = `${repoPath(repo).base}/issues`;
    // Filtering by our own login and by update time only narrows the list: a new issue was updated when created.
    const creator = login(await http.getJson('/user')) || undefined;
    const after = withMargin(since);
    const query = { state: 'all', creator, since: after, sort: 'created', direction: 'desc' };
    const found = await scan(http, path, query, marker, after);
    return typeof found === 'object' ? issueReceipt(found) : found;
  },
};

const COMMENT_ISSUE = Type.Object({
  repo: REPO_PARAMETER,
  number: ISSUE_NUMBER_PARAMETER,
  body: Type.String({ minLength: 1, maxLength: BODY_MAX_CHARACTERS, description: '评论内容，支持 Markdown' }),
});

const commentIssue: ConnectorWriteTool<typeof COMMENT_ISSUE> = {
  name: 'gitee_comment_issue',
  label: '评论 Gitee Issue',
  description: '在 Gitee Issue 下发表评论。不会直接发送：先生成确认卡，用户确认后才评论',
  effect: 'external_send',
  editable: 'body',
  parameters: COMMENT_ISSUE,
  preview(args) {
    return { target: `${args.repo} #${args.number}`, title: `评论 #${args.number}`, body: args.body };
  },
  async send(args, { http, repo, marker }) {
    const path = `${repoPath(repo).base}/issues/${encodeURIComponent(args.number)}/comments`;
    const created = await http.sendJson('POST', path, { body: withMarker(args.body, marker) });
    return commentReceipt(repo, args.number, asRecord(created));
  },
  async reconcile(args, { http, repo, marker, since }) {
    const path = `${repoPath(repo).base}/issues/${encodeURIComponent(args.number)}/comments`;
    const after = withMargin(since);
    const found = await scan(http, path, { since: after, order: 'desc' }, marker, after);
    return typeof found === 'object' ? commentReceipt(repo, args.number, found) : found;
  },
};

export const giteeWriteTools = [createIssue, commentIssue];
