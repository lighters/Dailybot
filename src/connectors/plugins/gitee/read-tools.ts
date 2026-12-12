import { Type } from '@earendil-works/pi-ai';
import { GITEE_ISSUE_STATES } from '../../../contracts/issue-watch.js';
import { giteeLink } from '../../../contracts/work-link.js';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  clip,
  CONNECTOR_COMMENT_LIMIT,
  CONNECTOR_LIST_LIMIT,
  ConnectorError,
  type ConnectorReadTool,
  type ConnectorToolResult,
} from '../../framework/contract.js';
import { ISSUE_NUMBER_PARAMETER, login, REPO_PARAMETER, repoPath } from './shared.js';

const DEFAULT_LIST_LIMIT = 20;
const DEFAULT_COMMENT_COUNT = 10;
const SHORT_SHA_LENGTH = 7;

const STATE_DESCRIPTION =
  '状态，默认 open。Gitee 另有“进行中”(progressing)和“已拒绝”(rejected)，只在 all 里出现';
const PULL_STATE_DESCRIPTION = '状态，默认 open。Gitee 的“已合并”(merged)与 closed 分开，只在 all 里出现';
const SINCE_DESCRIPTION = '只看这个时间之后有更新的条目，ISO 8601，例如 2026-10-01T00:00:00Z';

const stateParameter = (description: string) =>
  Type.Optional(Type.Union([Type.Literal('open'), Type.Literal('closed'), Type.Literal('all')], { description }));
const limitParameter = Type.Optional(
  Type.Integer({ minimum: 1, maximum: CONNECTOR_LIST_LIMIT, description: `最多返回几条，默认 ${DEFAULT_LIST_LIMIT}` })
);

function bounded(value: number | undefined, fallback: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value ?? fallback), 1), max);
}

/** Ask for one extra item so a cut list can say so without a second request. */
function firstItems(body: unknown, limit: number): [unknown[], boolean] {
  const all = asArray(body);
  return [all.slice(0, limit), all.length > limit];
}

function labelNames(labels: unknown): string[] {
  return asArray(labels).map(label => asString(asRecord(label).name));
}

// The v5 schema declares head/base as strings, but responses carry branch objects; accept both.
function branch(value: unknown): string {
  return typeof value === 'string' ? value : asString(asRecord(value).ref);
}

function result(items: Record<string, unknown>[], truncated: boolean): ConnectorToolResult {
  return { items, urls: items.map(item => asString(item.url)).filter(Boolean), truncated };
}

const LIST_ISSUES = Type.Object({
  repo: REPO_PARAMETER,
  state: stateParameter(STATE_DESCRIPTION),
  since: Type.Optional(Type.String({ description: SINCE_DESCRIPTION })),
  limit: limitParameter,
});

const listIssues: ConnectorReadTool<typeof LIST_ISSUES> = {
  name: 'gitee_list_issues',
  label: '查看 Gitee Issue',
  description: '列出 Gitee 仓库的 Issue（按更新时间倒序），返回编号、标题、状态、负责人、标签、更新时间和链接',
  effect: 'read',
  parameters: LIST_ISSUES,
  async execute(args, { http, repo }) {
    const path = repoPath(repo);
    const limit = bounded(args.limit, DEFAULT_LIST_LIMIT, CONNECTOR_LIST_LIMIT);
    const body = await http.getJson(`${path.base}/issues`, {
      state: args.state ?? 'open',
      since: args.since,
      sort: 'updated',
      direction: 'desc',
      per_page: limit + 1,
    });
    const [issues, more] = firstItems(body, limit);
    const items = issues.map(value => {
      const issue = asRecord(value);
      return {
        number: asString(issue.number),
        title: asString(issue.title),
        state: asString(issue.state),
        assignee: login(issue.assignee),
        labels: labelNames(issue.labels),
        updatedAt: asString(issue.updated_at),
        url: asString(issue.html_url),
      };
    });
    return result(items, more);
  },
};

const GET_ISSUE = Type.Object({
  repo: REPO_PARAMETER,
  number: ISSUE_NUMBER_PARAMETER,
  stateOnly: Type.Optional(Type.Boolean({ description: '仅核对编号和状态，不读取评论' })),
  comments: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: CONNECTOR_COMMENT_LIMIT,
      description: `最多带几条最新的评论，默认 ${DEFAULT_COMMENT_COUNT}`,
    })
  ),
});

const getIssue: ConnectorReadTool<typeof GET_ISSUE> = {
  name: 'gitee_get_issue',
  label: '读取 Gitee Issue',
  description: '读取一个 Gitee Issue 的正文和评论；正文过长会截断',
  effect: 'read',
  parameters: GET_ISSUE,
  async execute(args, { http, repo }) {
    const path = `${repoPath(repo).base}/issues/${encodeURIComponent(args.number)}`;
    const issue = asRecord(await http.getJson(path));
    if (args.stateOnly) {
      // A moved Issue or a partial response must never establish a watch's baseline.
      const link = giteeLink(asString(issue.html_url));
      if (typeof issue.id !== 'number' || !Number.isSafeInteger(issue.id) || issue.id <= 0 || issue.number !== args.number
        || link?.kind !== 'issue' || link.resource !== repo || !link.url.endsWith(`/issues/${args.number}`)
        || !GITEE_ISSUE_STATES.some(state => state === issue.state)) {
        throw new ConnectorError('invalid', '无法确认 Gitee Issue 的仓库、编号或状态');
      }
      return { items: [{ id: issue.id, number: args.number, state: issue.state }], urls: [], truncated: false };
    }
    const count = bounded(args.comments, DEFAULT_COMMENT_COUNT, CONNECTOR_COMMENT_LIMIT);
    // Newest first so the latest comments are kept; reversed back to reading order below.
    const listing = await http.getJson(`${path}/comments`, { order: 'desc', page: 1, per_page: count + 1 });
    const [notes, moreNotes] = firstItems(listing, count);
    let truncated = moreNotes;
    const comments = notes.reverse().map(value => {
      const note = asRecord(value);
      const [body, cut] = clip(asString(note.body));
      truncated ||= cut;
      return { author: login(note.user), createdAt: asString(note.created_at), body };
    });
    const [body, bodyCut] = clip(asString(issue.body));
    const item = {
      number: asString(issue.number),
      title: asString(issue.title),
      state: asString(issue.state),
      author: login(issue.user),
      assignee: login(issue.assignee),
      labels: labelNames(issue.labels),
      createdAt: asString(issue.created_at),
      updatedAt: asString(issue.updated_at),
      url: asString(issue.html_url),
      body,
      comments,
    };
    return result([item], truncated || bodyCut);
  },
};

const LIST_PULLS = Type.Object({
  repo: REPO_PARAMETER,
  state: stateParameter(PULL_STATE_DESCRIPTION),
  limit: limitParameter,
});

const listPulls: ConnectorReadTool<typeof LIST_PULLS> = {
  name: 'gitee_list_pulls',
  label: '查看 Gitee Pull Request',
  description: '列出 Gitee 仓库的 Pull Request（按更新时间倒序），返回编号、标题、状态、作者、分支、更新时间和链接',
  effect: 'read',
  parameters: LIST_PULLS,
  async execute(args, { http, repo }) {
    const path = repoPath(repo);
    const limit = bounded(args.limit, DEFAULT_LIST_LIMIT, CONNECTOR_LIST_LIMIT);
    const body = await http.getJson(`${path.base}/pulls`, {
      state: args.state ?? 'open',
      sort: 'updated',
      direction: 'desc',
      per_page: limit + 1,
    });
    const [pulls, more] = firstItems(body, limit);
    const items = pulls.map(value => {
      const pull = asRecord(value);
      return {
        number: asNumber(pull.number),
        title: asString(pull.title),
        state: asString(pull.state),
        author: login(pull.user),
        head: branch(pull.head),
        base: branch(pull.base),
        updatedAt: asString(pull.updated_at),
        url: asString(pull.html_url),
      };
    });
    return result(items, more);
  },
};

const LIST_COMMITS = Type.Object({
  repo: REPO_PARAMETER,
  since: Type.Optional(Type.String({ description: '只看这个时间之后的提交，ISO 8601，例如 2026-10-01T00:00:00Z' })),
  limit: limitParameter,
});

const listCommits: ConnectorReadTool<typeof LIST_COMMITS> = {
  name: 'gitee_list_commits',
  label: '查看 Gitee 提交',
  description: '列出 Gitee 仓库默认分支最近的提交，返回 SHA 前 7 位、标题行、作者、时间和链接',
  effect: 'read',
  parameters: LIST_COMMITS,
  async execute(args, { http, repo }) {
    const path = repoPath(repo);
    const limit = bounded(args.limit, DEFAULT_LIST_LIMIT, CONNECTOR_LIST_LIMIT);
    const body = await http.getJson(`${path.base}/commits`, { since: args.since, per_page: limit + 1 });
    const [commits, more] = firstItems(body, limit);
    const items = commits.map(value => {
      const commit = asRecord(value);
      const detail = asRecord(commit.commit);
      const author = asRecord(detail.author);
      return {
        sha: asString(commit.sha).slice(0, SHORT_SHA_LENGTH),
        message: asString(detail.message).split('\n')[0],
        author: asString(author.name) || login(commit.author),
        date: asString(author.date),
        url: asString(commit.html_url),
      };
    });
    return result(items, more);
  },
};

export const giteeReadTools = [listIssues, getIssue, listPulls, listCommits];
