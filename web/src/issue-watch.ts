import type { AppSource } from '../../src/contracts/app-source';
import {
  GITEE_ISSUE_NUMBER, type GiteeIssueState, type IssueChange, type IssueWatch, type IssueWatchStatus,
} from '../../src/contracts/issue-watch';
import { giteeLink, RESOURCE_INPUT_CHARACTERS, workLink, type WorkLink } from '../../src/contracts/work-link';
import { shanghaiTime } from './shanghai-time';

function linkNumber(link: WorkLink | undefined, repo: string) {
  if (link?.connectorId !== 'gitee' || link.kind !== 'issue' || link.resource !== repo) return;
  const value = link.url.split('/').at(-1);
  if (value && GITEE_ISSUE_NUMBER.test(value)) return value;
}

/** Extract a suggestion only. The user opts into watching it, and still has to choose a time and save. */
export function issueInDraft(text: string, source?: AppSource | null): IssueWatch | undefined {
  if (source?.connectorId !== 'gitee' || !text.includes('/issues/')) return;
  const number = linkNumber(workLink(text), source.resource);
  if (number) return { number };
}

export function issueNumber(input: string, repo: string) {
  if (input.length > RESOURCE_INPUT_CHARACTERS) return;
  const text = input.trim();
  const number = text.replace(/^#/u, '');
  return GITEE_ISSUE_NUMBER.test(number) ? number : linkNumber(giteeLink(text), repo);
}

const labels: Record<GiteeIssueState, string> = { open: '待处理', progressing: '进行中', closed: '已关闭', rejected: '已拒绝' };
export const issueStateLabel = (state: GiteeIssueState) => labels[state];

export function issueChangeLabel({ number, from, to }: IssueChange) {
  return `#${number} · ${labels[from]} → ${labels[to]}`;
}

export function issueSummary({ number }: IssueWatch, status?: IssueWatchStatus) {
  if (!status) return `#${number} · 等待首次核对`;
  const value = status.state === status.baseline ? `#${number} · ${labels[status.state]}`
    : issueChangeLabel({ number, from: status.baseline, to: status.state });
  return `${value} · ${shanghaiTime(status.checkedAt)} 核对`;
}
