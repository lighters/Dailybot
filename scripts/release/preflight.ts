const RELEASE_BRANCH = 'main';

export interface ReleaseEnv {
  branch: string;
  dirty: boolean;
  headSha: string;
  remoteSha: string;
  ghReady: boolean;
  signingKeyPresent: boolean;
}

export const PROBLEM_DIRTY = '工作区有未提交的改动';
export const PROBLEM_UNPUSHED = 'HEAD 尚未推送到 origin/main';
export const PROBLEM_GH = 'gh 未登录或无法访问仓库';
export const PROBLEM_SIGNING_KEY = 'Keychain 中没有发布签名私钥';

export function preflightProblems(env: ReleaseEnv): string[] {
  const problems: string[] = [];
  if (env.branch !== RELEASE_BRANCH) problems.push(`当前分支不是 ${RELEASE_BRANCH}（是 ${env.branch}）`);
  if (env.dirty) problems.push(PROBLEM_DIRTY);
  if (env.headSha !== env.remoteSha) problems.push(PROBLEM_UNPUSHED);
  if (!env.ghReady) problems.push(PROBLEM_GH);
  if (!env.signingKeyPresent) problems.push(PROBLEM_SIGNING_KEY);
  return problems;
}
