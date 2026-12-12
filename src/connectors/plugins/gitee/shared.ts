import { Type } from '@earendil-works/pi-ai';
import { asRecord, asString, ConnectorError } from '../../framework/contract.js';

export const GITEE_WEB = 'https://gitee.com';

const REPO_PATTERN = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u;

export const REPO_PARAMETER = Type.String({ description: 'Gitee 仓库，格式 owner/name，例如 acme/widgets' });
export const ISSUE_NUMBER_PARAMETER = Type.String({ minLength: 1, description: 'Issue 编号，Gitee 是字母数字串，例如 I8ABC' });

export interface RepoPath {
  owner: string;
  name: string;
  /** `/repos/{owner}/{name}` with both parts URL-encoded. */
  base: string;
}

export function parseRepoPath(repo: string): RepoPath | undefined {
  const match = REPO_PATTERN.exec(repo);
  if (!match || match.slice(1).some(part => /^\.+$/u.test(part))) return undefined;
  const [, owner, name] = match;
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
