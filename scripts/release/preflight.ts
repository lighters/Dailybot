import { BRIDGE_END, bridgeActive } from './bridge.js';
import { certificateExpiresSoon } from './signing.js';

const RELEASE_BRANCH = 'main';

export interface ReleaseEnv {
  branch: string;
  dirty: boolean;
  headSha: string;
  remoteSha: string;
  ghReady: boolean;
  signingKeyPresent: boolean;
  /** `--bridge` was given: this release also carries the Tauri updater assets. */
  bridge: boolean;
  /** `--local` was given: nothing goes to GitHub, so gh is not needed. */
  local: boolean;
  signingIdentity: string | null;
  certificateExpiry: Date | null;
  now: Date;
}

export const PROBLEM_DIRTY = '工作区有未提交的改动';
export const PROBLEM_UNPUSHED = 'HEAD 尚未推送到 origin/main';
export const PROBLEM_GH = 'gh 未登录或无法访问仓库';
export const PROBLEM_SIGNING_KEY = 'Keychain 中没有发布签名私钥';
export const PROBLEM_SIGNING_CERT =
  '找不到代码签名证书“Dailybot Local Signing”，已停止发布（见 runbook“一次性设置：代码签名证书”）';
export const PROBLEM_BRIDGE_ENDED = `Tauri 过渡期已在 ${BRIDGE_END} 结束，不能再加 --bridge`;
export const PROBLEM_CERT_EXPIRING = '代码签名证书将在 30 天内过期，请先续期，否则已装客户端无法更新';

export function preflightProblems(env: ReleaseEnv): string[] {
  const problems: string[] = [];
  if (env.branch !== RELEASE_BRANCH) problems.push(`当前分支不是 ${RELEASE_BRANCH}（是 ${env.branch}）`);
  if (env.dirty) problems.push(PROBLEM_DIRTY);
  if (env.headSha !== env.remoteSha) problems.push(PROBLEM_UNPUSHED);
  if (!env.local && !env.ghReady) problems.push(PROBLEM_GH);
  // The minisign key signs only the Tauri bridge archive, so it is needed only when the bridge is requested.
  if (env.bridge && !bridgeActive(env.now)) problems.push(PROBLEM_BRIDGE_ENDED);
  else if (env.bridge && !env.signingKeyPresent) problems.push(PROBLEM_SIGNING_KEY);
  if (env.signingIdentity === null || env.certificateExpiry === null) problems.push(PROBLEM_SIGNING_CERT);
  else if (certificateExpiresSoon(env.certificateExpiry, env.now)) problems.push(PROBLEM_CERT_EXPIRING);
  return problems;
}
