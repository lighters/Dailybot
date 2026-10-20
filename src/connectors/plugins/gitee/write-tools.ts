import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asRecord,
  asString,
  type ConnectorReceipt,
  type ConnectorWriteTool,
  markerComment,
} from '../../framework/contract.js';
import { GITEE_WEB, ISSUE_NUMBER_PARAMETER, REPO_PARAMETER, repoPath } from './shared.js';

const TITLE_MAX_CHARACTERS = 256;
const BODY_MAX_CHARACTERS = 20_000;
/** How many of the newest issues or comments reconcile reads back when looking for the marker. */
const RECONCILE_WINDOW = 30;

function withMarker(body: string, marker: string): string {
  return `${body}\n\n${markerComment(marker)}`;
}

function findMarked(listing: unknown, marker: string): Record<string, unknown> | undefined {
  const needle = markerComment(marker);
  return asArray(listing)
    .map(asRecord)
    .find(entry => asString(entry.body).includes(needle));
}

function issueReceipt(issue: Record<string, unknown>): ConnectorReceipt {
  return { id: asString(issue.number), url: asString(issue.html_url) };
}

// Gitee comment bodies have no html_url; the issue page anchors each comment as #note_<id>.
function commentReceipt(repo: string, number: string, comment: Record<string, unknown>): ConnectorReceipt {
  const id = asString(comment.id);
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
  parameters: CREATE_ISSUE,
  preview(args) {
    return { target: args.repo, title: args.title, body: args.body };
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
  async reconcile(_args, { http, repo, marker }) {
    const listing = await http.getJson(`${repoPath(repo).base}/issues`, {
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: RECONCILE_WINDOW,
    });
    const found = findMarked(listing, marker);
    return found && issueReceipt(found);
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
  parameters: COMMENT_ISSUE,
  preview(args) {
    return { target: `${args.repo} #${args.number}`, title: `评论 #${args.number}`, body: args.body };
  },
  async send(args, { http, repo, marker }) {
    const path = `${repoPath(repo).base}/issues/${encodeURIComponent(args.number)}/comments`;
    const created = await http.sendJson('POST', path, { body: withMarker(args.body, marker) });
    return commentReceipt(repo, args.number, asRecord(created));
  },
  async reconcile(args, { http, repo, marker }) {
    const path = `${repoPath(repo).base}/issues/${encodeURIComponent(args.number)}/comments`;
    const listing = await http.getJson(path, { order: 'desc', page: 1, per_page: RECONCILE_WINDOW });
    const found = findMarked(listing, marker);
    return found && commentReceipt(repo, args.number, found);
  },
};

export const giteeWriteTools = [createIssue, commentIssue];
