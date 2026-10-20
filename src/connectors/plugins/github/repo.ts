import { Type } from '@earendil-works/pi-ai';
import { ConnectorError } from '../../framework/contract.js';

const REPO_PART = /^[A-Za-z0-9_.-]+$/u;

export const REPO_PARAMETER = Type.String({ description: '仓库，格式为 owner/name，例如 acme/widgets' });

/** The repository as an encoded path prefix; rejected before any request so a bad name never reaches the client. */
export function repoPath(repo: string): string {
  const parts = repo.split('/');
  const valid = parts.length === 2 && parts.every(part => REPO_PART.test(part) && part !== '.' && part !== '..');
  if (!valid) throw new ConnectorError('invalid', '仓库格式应为 owner/name');
  return `/repos/${parts.map(encodeURIComponent).join('/')}`;
}
