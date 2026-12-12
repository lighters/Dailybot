import { Type } from '@earendil-works/pi-ai';
import { giteeRepoParts } from '../../../contracts/work-link.js';
import { asRecord, asString, ConnectorError } from '../../framework/contract.js';

export { GITEE_WEB } from '../../../contracts/work-link.js';

export const REPO_PARAMETER = Type.String({ description: 'Gitee 仓库，格式 owner/name，例如 acme/widgets' });
export const ISSUE_NUMBER_PARAMETER = Type.String({ minLength: 1, description: 'Issue 编号，Gitee 是字母数字串，例如 I8ABC' });

export interface RepoPath {
  owner: string;
  name: string;
  /** `/repos/{owner}/{name}` with both parts URL-encoded. */
  base: string;
}

export function parseRepoPath(repo: string): RepoPath | undefined {
  const parts = giteeRepoParts(repo);
  if (!parts) return undefined;
  const { owner, name } = parts;
  return { owner, name, base: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}` };
}

export function repoPath(repo: string): RepoPath {
  const path = parseRepoPath(repo);
  if (!path) throw new ConnectorError('invalid', '仓库格式应为 owner/name');
  return path;
}

export function login(user: unknown): string {
  return asString(asRecord(user).login);
}
