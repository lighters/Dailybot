import { asArray, asRecord, asString, type ConnectorPlugin, type ConnectorResource } from '../../framework/contract.js';
import { giteeReadTools } from './read-tools.js';
import { giteeWriteTools } from './write-tools.js';

const RESOURCE_PAGE_SIZE = 50;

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
    resource: { kind: 'repository', label: '仓库' },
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
    const items = repos.map((value): ConnectorResource => {
      const repo = asRecord(value);
      const fullName = asString(repo.full_name);
      return { id: fullName, name: fullName, private: repo.private === true, url: asString(repo.html_url) };
    });
    return { items, hasMore: repos.length === RESOURCE_PAGE_SIZE };
  },

  readTools: giteeReadTools,
  writeTools: giteeWriteTools,
};
