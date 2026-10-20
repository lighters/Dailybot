import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  clip,
  CONNECTOR_COMMENT_LIMIT,
  CONNECTOR_LIST_LIMIT,
  type ConnectorHttp,
  type ConnectorReadTool,
} from '../../framework/contract.js';
import { REPO_PARAMETER, repoPath } from './repo.js';

const DEFAULT_LIST_LIMIT = 20;
const DEFAULT_COMMENT_LIMIT = 10;
const SHORT_SHA_LENGTH = 7;
// The issues endpoint mixes pull requests in, so one page is fetched wider than the limit and filtered.
const ISSUE_PAGE_SIZE = 50;

const STATE = Type.Optional(
  Type.Union([Type.Literal('open'), Type.Literal('closed'), Type.Literal('all')], {
    description: '状态：open 未关闭，closed 已关闭，all 全部；默认 open',
  })
);
const SINCE = Type.Optional(Type.String({ description: '只看这个时间之后更新的条目，ISO 8601 格式，例如 2026-10-01T00:00:00Z' }));
const LIMIT = Type.Optional(
  Type.Integer({ minimum: 1, maximum: CONNECTOR_LIST_LIMIT, description: `最多返回几条，默认 ${DEFAULT_LIST_LIMIT}` })
);

function bounded(value: number | undefined, fallback: number, maximum: number): number {
  return Math.min(Math.max(1, Math.trunc(value ?? fallback)), maximum);
}

function login(user: unknown): string {
  return asString(asRecord(user).login);
}

function labelNames(labels: unknown): string[] {
  return asArray(labels).map(label => (typeof label === 'string' ? label : asString(asRecord(label).name)));
}

function issueSummary(value: unknown) {
  const issue = asRecord(value);
  return {
    number: asNumber(issue.number),
    title: asString(issue.title),
    state: asString(issue.state),
    author: login(issue.user),
    assignees: asArray(issue.assignees).map(login),
    labels: labelNames(issue.labels),
    comments: asNumber(issue.comments),
    updatedAt: asString(issue.updated_at),
    url: asString(issue.html_url),
  };
}

const listIssuesParameters = Type.Object({ repo: REPO_PARAMETER, state: STATE, since: SINCE, limit: LIMIT });

const listIssues: ConnectorReadTool<typeof listIssuesParameters> = {
  name: 'github_list_issues',
  label: '读取 GitHub issue 列表',
  description: '列出仓库的 issue（不含拉取请求），按更新时间从新到旧，返回编号、标题、状态、负责人、标签和链接。',
  effect: 'read',
  parameters: listIssuesParameters,
  async execute(args, { http, repo }) {
    const path = `${repoPath(repo)}/issues`;
    const limit = bounded(args.limit, DEFAULT_LIST_LIMIT, CONNECTOR_LIST_LIMIT);
    const query = { state: args.state ?? 'open', since: args.since, sort: 'updated', direction: 'desc', per_page: ISSUE_PAGE_SIZE };
    const page = asArray(await http.getJson(path, query));
    const issues = page.filter(issue => asRecord(issue).pull_request === undefined).map(issueSummary);
    const items = issues.slice(0, limit);
    return {
      items,
      urls: items.map(item => item.url),
      truncated: issues.length > limit || page.length === ISSUE_PAGE_SIZE,
    };
  },
};

/** The last `limit` comments: the newest ones say most about where an issue stands. */
async function recentComments(http: ConnectorHttp, path: string, total: number, limit: number): Promise<unknown[]> {
  if (total === 0) return [];
  const lastPage = Math.max(1, Math.ceil(total / limit));
  const last = asArray(await http.getJson(path, { per_page: limit, page: lastPage }));
  if (last.length >= limit || lastPage === 1) return last.slice(-limit);
  const previous = asArray(await http.getJson(path, { per_page: limit, page: lastPage - 1 }));
  return [...previous, ...last].slice(-limit);
}

const getIssueParameters = Type.Object({
  repo: REPO_PARAMETER,
  number: Type.Integer({ minimum: 1, description: 'issue 编号' }),
  comments: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: CONNECTOR_COMMENT_LIMIT,
      description: `最多读取最近几条评论，默认 ${DEFAULT_COMMENT_LIMIT}`,
    })
  ),
});

const getIssue: ConnectorReadTool<typeof getIssueParameters> = {
  name: 'github_get_issue',
  label: '读取 GitHub issue',
  description: '读取一个 issue 的正文和最近的评论；过长的正文会被截断。',
  effect: 'read',
  parameters: getIssueParameters,
  async execute(args, { http, repo }) {
    const path = `${repoPath(repo)}/issues/${encodeURIComponent(String(args.number))}`;
    const issue = asRecord(await http.getJson(path));
    const total = asNumber(issue.comments) ?? 0;
    const wanted = args.comments === 0 ? 0 : bounded(args.comments, DEFAULT_COMMENT_LIMIT, CONNECTOR_COMMENT_LIMIT);
    const comments = wanted === 0 ? [] : await recentComments(http, `${path}/comments`, total, wanted);
    const [body, bodyCut] = clip(asString(issue.body));
    let truncated = bodyCut || total > comments.length;
    const commentItems = comments.map(value => {
      const entry = asRecord(value);
      const [text, cut] = clip(asString(entry.body));
      truncated ||= cut;
      return {
        id: asString(entry.id),
        author: login(entry.user),
        createdAt: asString(entry.created_at),
        body: text,
        url: asString(entry.html_url),
      };
    });
    const item = { ...issueSummary(issue), body, comments: commentItems };
    return { items: [item], urls: [item.url], truncated };
  },
};

const listPullsParameters = Type.Object({ repo: REPO_PARAMETER, state: STATE, limit: LIMIT });

const listPulls: ConnectorReadTool<typeof listPullsParameters> = {
  name: 'github_list_pulls',
  label: '读取 GitHub 拉取请求',
  description: '列出仓库的拉取请求，按更新时间从新到旧，返回编号、标题、状态、作者、分支和链接。',
  effect: 'read',
  parameters: listPullsParameters,
  async execute(args, { http, repo }) {
    const limit = bounded(args.limit, DEFAULT_LIST_LIMIT, CONNECTOR_LIST_LIMIT);
    const query = { state: args.state ?? 'open', sort: 'updated', direction: 'desc', per_page: limit + 1 };
    const page = asArray(await http.getJson(`${repoPath(repo)}/pulls`, query));
    const items = page.slice(0, limit).map(value => {
      const pull = asRecord(value);
      return {
        number: asNumber(pull.number),
        title: asString(pull.title),
        state: asString(pull.state),
        draft: pull.draft === true,
        merged: typeof pull.merged_at === 'string',
        author: login(pull.user),
        head: asString(asRecord(pull.head).ref),
        base: asString(asRecord(pull.base).ref),
        updatedAt: asString(pull.updated_at),
        url: asString(pull.html_url),
      };
    });
    return { items, urls: items.map(item => item.url), truncated: page.length > limit };
  },
};

const listCommitsParameters = Type.Object({ repo: REPO_PARAMETER, since: SINCE, limit: LIMIT });

const listCommits: ConnectorReadTool<typeof listCommitsParameters> = {
  name: 'github_list_commits',
  label: '读取 GitHub 提交',
  description: '列出仓库默认分支最近的提交，返回短 SHA、标题行、作者、时间和链接。',
  effect: 'read',
  parameters: listCommitsParameters,
  async execute(args, { http, repo }) {
    const limit = bounded(args.limit, DEFAULT_LIST_LIMIT, CONNECTOR_LIST_LIMIT);
    const page = asArray(await http.getJson(`${repoPath(repo)}/commits`, { since: args.since, per_page: limit + 1 }));
    const items = page.slice(0, limit).map(value => {
      const entry = asRecord(value);
      const commit = asRecord(entry.commit);
      const gitAuthor = asRecord(commit.author);
      return {
        sha: asString(entry.sha).slice(0, SHORT_SHA_LENGTH),
        message: asString(commit.message).split('\n')[0],
        author: login(entry.author) || asString(gitAuthor.name),
        date: asString(gitAuthor.date),
        url: asString(entry.html_url),
      };
    });
    return { items, urls: items.map(item => item.url), truncated: page.length > limit };
  },
};

export const githubReadTools: readonly ConnectorReadTool[] = [listIssues, getIssue, listPulls, listCommits];
