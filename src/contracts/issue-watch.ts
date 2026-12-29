/** A Gitee watch uses the plan's one selected repository and connection. */
export interface IssueWatch { number: string }
export interface IssueBlock { id: string; routineId: string; createdAt: string }
export const GITEE_ISSUE_NUMBER = /^I[A-Z0-9]{1,63}$/u;
export const GITEE_ISSUE_STATES = ['open', 'progressing', 'closed', 'rejected'] as const;
export type GiteeIssueState = typeof GITEE_ISSUE_STATES[number];

export interface IssueWatchStatus {
  state: GiteeIssueState;
  checkedAt: string;
  /** First observation, then the state last handled by a successful automatic run. */
  baseline: GiteeIssueState;
}

export interface IssueProbe extends IssueWatchStatus {
  probeId: string;
  resetBaseline: boolean;
}

export interface IssueChange extends IssueWatch {
  from: GiteeIssueState;
  to: GiteeIssueState;
}
