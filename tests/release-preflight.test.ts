import { expect, test } from 'vitest';
import { preflightProblems, type ReleaseEnv } from '../scripts/release/preflight.js';

const ready: ReleaseEnv = {
  branch: 'main',
  dirty: false,
  headSha: 'abc',
  remoteSha: 'abc',
  ghReady: true,
  signingKeyPresent: true,
  updaterConfigured: true,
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

test('preflight reports an unusable gh', () => {
  expect(preflightProblems({ ...ready, ghReady: false })).toEqual(['gh 未登录或无法访问仓库']);
});

test('preflight reports a missing signing key', () => {
  expect(preflightProblems({ ...ready, signingKeyPresent: false })).toEqual(['Keychain 中没有发布签名私钥']);
});

test('preflight reports an unconfigured updater', () => {
  expect(preflightProblems({ ...ready, updaterConfigured: false })).toEqual([
    '更新签名公钥未配置（tauri.conf.json 的 plugins.updater.pubkey 为空或 createUpdaterArtifacts 未开启）',
  ]);
});
