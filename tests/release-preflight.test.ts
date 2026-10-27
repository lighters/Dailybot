import { expect, test } from 'vitest';
import {
  PROBLEM_BRIDGE_ENDED,
  PROBLEM_CERT_EXPIRING,
  PROBLEM_SIGNING_CERT,
  PROBLEM_SIGNING_KEY,
  preflightProblems,
  type ReleaseEnv,
} from '../scripts/release/preflight.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-10-21T04:00:00Z');
const AFTER_BRIDGE = new Date('2026-11-05T04:00:00Z');

const ready: ReleaseEnv = {
  branch: 'main',
  dirty: false,
  headSha: 'abc',
  remoteSha: 'abc',
  ghReady: true,
  signingKeyPresent: true,
  bridge: false,
  local: false,
  signingIdentity: '0123456789ABCDEF0123456789ABCDEF01234567',
  certificateExpiry: new Date(NOW.getTime() + 365 * DAY_MS),
  now: NOW,
};

test('preflight passes when every condition is met', () => {
  expect(preflightProblems(ready)).toEqual([]);
});

test('preflight reports a branch other than main', () => {
  expect(preflightProblems({ ...ready, branch: 'dev' })).toEqual(['当前分支不是 main（是 dev）']);
});

test('preflight reports a dirty working tree', () => {
  expect(preflightProblems({ ...ready, dirty: true })).toEqual(['工作区有未提交的改动']);
});

test('preflight reports HEAD that differs from origin/main', () => {
  expect(preflightProblems({ ...ready, remoteSha: 'def' })).toEqual(['HEAD 尚未推送到 origin/main']);
});

test('preflight reports an unusable gh, except for a local install that never reaches GitHub', () => {
  expect(preflightProblems({ ...ready, ghReady: false })).toEqual(['gh 未登录或无法访问仓库']);
  expect(preflightProblems({ ...ready, ghReady: false, local: true })).toEqual([]);
});

test('a local install still needs main, a clean tree and a pushed HEAD', () => {
  expect(preflightProblems({ ...ready, local: true, branch: 'dev', dirty: true, remoteSha: 'def' })).toEqual([
    '当前分支不是 main（是 dev）',
    '工作区有未提交的改动',
    'HEAD 尚未推送到 origin/main',
  ]);
});

test('preflight stops when the signing identity is missing instead of falling back to ad-hoc', () => {
  expect(preflightProblems({ ...ready, signingIdentity: null })).toEqual([PROBLEM_SIGNING_CERT]);
  expect(PROBLEM_SIGNING_CERT).toBe(
    '找不到代码签名证书“Dailybot Local Signing”，已停止发布（见 runbook“一次性设置：代码签名证书”）',
  );
});

test('preflight reports the signing certificate once when its expiry cannot be read', () => {
  expect(preflightProblems({ ...ready, certificateExpiry: null })).toEqual([PROBLEM_SIGNING_CERT]);
  expect(preflightProblems({ ...ready, signingIdentity: null, certificateExpiry: null })).toEqual([PROBLEM_SIGNING_CERT]);
});

test('preflight reports a certificate that expires in 29 days but not one that expires in 31', () => {
  const in29 = new Date(NOW.getTime() + 29 * DAY_MS);
  const in31 = new Date(NOW.getTime() + 31 * DAY_MS);
  expect(preflightProblems({ ...ready, certificateExpiry: in29 })).toEqual([PROBLEM_CERT_EXPIRING]);
  expect(preflightProblems({ ...ready, certificateExpiry: in31 })).toEqual([]);
  expect(PROBLEM_CERT_EXPIRING).toBe('代码签名证书将在 30 天内过期，请先续期，否则已装客户端无法更新');
});

test('preflight needs the minisign key only when the Tauri bridge is requested', () => {
  expect(preflightProblems({ ...ready, signingKeyPresent: false })).toEqual([]);
  expect(preflightProblems({ ...ready, bridge: true, signingKeyPresent: false })).toEqual([PROBLEM_SIGNING_KEY]);
  expect(PROBLEM_SIGNING_KEY).toBe('Keychain 中没有发布签名私钥');
});

test('preflight refuses the Tauri bridge from 2026-11-05 Shanghai time', () => {
  const later = { ...ready, now: AFTER_BRIDGE, certificateExpiry: new Date(AFTER_BRIDGE.getTime() + 365 * DAY_MS) };
  expect(preflightProblems(later)).toEqual([]);
  expect(preflightProblems({ ...later, bridge: true })).toEqual([PROBLEM_BRIDGE_ENDED]);
  expect(PROBLEM_BRIDGE_ENDED).toBe('Tauri 过渡期已在 2026-11-04 结束，不能再加 --bridge');
});

test('preflight no longer checks the Tauri updater config', async () => {
  const preflight: Record<string, unknown> = await import('../scripts/release/preflight.js');
  expect(preflight).not.toHaveProperty('PROBLEM_UPDATER');
});
