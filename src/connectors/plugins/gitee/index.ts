import { APP_RESOURCE_LIMIT } from '../../../contracts/app-source.js';
import { asArray, asRecord, asString, ConnectorError, type ConnectorPlugin, type ConnectorResource } from '../../framework/contract.js';
import { giteeReadTools } from './read-tools.js';
import { GITEE_WEB, parseRepoPath } from './shared.js';
import { giteeWriteTools } from './write-tools.js';

const RESOURCE_PAGE_SIZE = 50;
const RESOURCE = {
  kind: 'repository',
  label: '仓库',
  pasteHint: '仓库、Issue、PR 链接或 owner/repo',
  exactLookup: true,
} as const;

// Match the original path before any URL parser can collapse dot segments or turn a backslash into a slash.
const REPO_LINK = /^https:\/\/gitee\.com\/([^/?#]+\/[^/?#]+)(\/(?:issues\/I[A-Z0-9]+|pulls\/[1-9]\d*))?\/?(?:[?#]\S*)?$/u;

function repository(value: unknown): ConnectorResource | undefined {
  const repo = asRecord(value);
  const id = asString(repo.full_name);
  if (id.length > APP_RESOURCE_LIMIT || !parseRepoPath(id)) return undefined;
  return { id, name: id, private: repo.private === true, url: `${GITEE_WEB}/${id}` };
}

const SCOPES_HINT =
  '创建私人令牌时勾选 user_info、projects、pull_requests、issues。' +
  'issues 包含写入：需要让助手新建 Issue 或发表评论时必须勾选，没有它写入会被 Gitee 拒绝。';

export const giteePlugin: ConnectorPlugin = {
  manifest: {
    id: 'gitee',
    name: 'Gitee',
    description: '读取已授权 Gitee 仓库的 Issue、Pull Request 和提交；经你确认后新建 Issue 或发表评论',
    version: 1,
    apiBase: 'https://gitee.com/api/v5',
    auth: {
      kind: 'token',
      fields: [
        {
          key: 'token',
          label: '私人令牌',
          placeholder: '在 Gitee 设置 → 私人令牌中生成后粘贴',
          sensitive: true,
          required: true,
        },
      ],
      tokenField: 'token',
      // The v5 API documents only the access_token parameter for authentication.
      placement: { kind: 'query', name: 'access_token' },
      tokenUrl: 'https://gitee.com/profile/personal_access_tokens',
      scopesHint: SCOPES_HINT,
    },
    resource: RESOURCE,
  },

  async verify(http) {
    const user = asRecord(await http.getJson('/user'));
    return {
      login: asString(user.login),
      name: asString(user.name) || undefined,
      avatarUrl: asString(user.avatar_url) || undefined,
    };
  },

  async listResources(http, page) {
    const body = await http.getJson('/user/repos', {
      type: 'all',
      sort: 'updated',
      direction: 'desc',
      page,
      per_page: RESOURCE_PAGE_SIZE,
    });
    const repos = asArray(body);
    const items = repos.map(repository).filter(item => item !== undefined);
    return { items, hasMore: repos.length === RESOURCE_PAGE_SIZE };
  },

  async checkResource(http, input) {
    const link = REPO_LINK.exec(input);
    if (link?.[2] && link[1].endsWith('.git')) return undefined;
    const id = link ? link[1].replace(/\.git$/u, '') : input;
    const path = parseRepoPath(id);
    if (!path) return undefined;
    if (id.length > APP_RESOURCE_LIMIT) throw new ConnectorError('invalid', `仓库路径不能超过 ${APP_RESOURCE_LIMIT} 字。`);
    try {
      // Issue and PR URLs only identify their repository. A renamed or moved target needs a fresh link.
      const found = repository(await http.getJson(path.base));
      return found?.id === id ? found : undefined;
    } catch (error) {
      if (error instanceof ConnectorError && error.kind === 'not_found') return undefined;
      if (error instanceof ConnectorError && error.kind === 'forbidden') {
        throw new ConnectorError('forbidden', '请确认当前账号能访问这个仓库，且 Gitee 私人令牌已勾选 projects。');
      }
      throw error;
    }
  },

  readTools: giteeReadTools,
  writeTools: giteeWriteTools,
};
