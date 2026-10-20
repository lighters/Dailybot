import { asArray, asRecord, asString, type ConnectorPlugin } from '../../framework/contract.js';
import { githubReadTools } from './read-tools.js';
import { githubWriteTools } from './write-tools.js';

const REPOSITORY_PAGE_SIZE = 50;

const SCOPES_HINT = [
  '请创建细粒度个人访问令牌（Fine-grained token），选择要让 Dailybot 访问的仓库，并在 Repository permissions 中设置：',
  'Metadata、Contents、Pull requests 为只读（Read-only），Issues 为读写（Read and write）。',
  '如果只想让 Dailybot 读取，Issues 也可以选只读；这时创建 issue 和评论会被 GitHub 拒绝。',
].join('');

export const githubPlugin: ConnectorPlugin = {
  manifest: {
    id: 'github',
    name: 'GitHub',
    description: '读取仓库的 issue、拉取请求和提交；经你确认后创建 issue 或发表评论。',
    version: 1,
    apiBase: 'https://api.github.com',
    auth: {
      kind: 'token',
      fields: [{ key: 'token', label: '个人访问令牌', placeholder: 'github_pat_…', sensitive: true, required: true }],
      tokenField: 'token',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      tokenUrl: 'https://github.com/settings/personal-access-tokens/new',
      scopesHint: SCOPES_HINT,
    },
    resource: { kind: 'repository', label: '仓库' },
  },
  async verify(http) {
    const user = asRecord(await http.getJson('/user'));
    const name = asString(user.name);
    const avatarUrl = asString(user.avatar_url);
    return {
      login: asString(user.login),
      ...(name ? { name } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    };
  },
  async listResources(http, page) {
    const query = {
      per_page: REPOSITORY_PAGE_SIZE,
      page,
      sort: 'updated',
      affiliation: 'owner,collaborator,organization_member',
    };
    const repos = asArray(await http.getJson('/user/repos', query));
    const items = repos.map(value => {
      const repo = asRecord(value);
      const fullName = asString(repo.full_name);
      return { id: fullName, name: fullName, private: repo.private === true, url: asString(repo.html_url) };
    });
    return { items, hasMore: repos.length === REPOSITORY_PAGE_SIZE };
  },
  readTools: githubReadTools,
  writeTools: githubWriteTools,
};
