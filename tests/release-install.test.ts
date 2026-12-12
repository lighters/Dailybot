import { expect, test } from 'vitest';
import {
  PROBLEM_NOT_INSTALLED,
  PROBLEM_REPO_HOSTED,
  assertLocalUpgrade,
  assertUpdateChannel,
  busyHost,
  installedBuildMatches,
  localInstallProblems,
  nextLocalVersion,
  parseServiceStatus,
  updatesRoot,
  type InstallTarget,
} from '../scripts/release/install.js';

const build = { version: '0.20261027.0', commit: 'abc', builtAt: '2026-10-27T03:00:00.000Z', dirty: false };
const target: InstallTarget = { installed: true, source: 'app', activeTasks: 0, healthy: true, version: build };

test('a local install needs a client-hosted service with no queued or running task', () => {
  expect(localInstallProblems(target)).toEqual([]);
  expect(localInstallProblems({ ...target, installed: false })).toEqual([PROBLEM_NOT_INSTALLED]);
  expect(localInstallProblems({ ...target, source: 'repo' })).toEqual([PROBLEM_REPO_HOSTED]);
  expect(localInstallProblems({ ...target, activeTasks: 2 })).toEqual([busyHost(2)]);
  expect(busyHost(2)).toBe('宿主上还有 2 项任务在排队或运行，换应用会打断它们；等它们完成后再试');
});

test('the installed build matches only on the same version and commit from a clean build', () => {
  expect(installedBuildMatches(build, '0.20261027.0', 'abc')).toBe(true);
  expect(installedBuildMatches(null, '0.20261027.0', 'abc')).toBe(false);
  expect(installedBuildMatches({ ...build, version: '0.20261026.0' }, '0.20261027.0', 'abc')).toBe(false);
  expect(installedBuildMatches({ ...build, commit: 'def' }, '0.20261027.0', 'abc')).toBe(false);
  expect(installedBuildMatches({ ...build, dirty: true }, '0.20261027.0', 'abc')).toBe(false);
});

test('parseServiceStatus reads what the service CLI prints with --json', () => {
  const status = {
    installed: true,
    running: true,
    source: 'app',
    health: { ok: true, reasons: [], activeTasks: 1 },
    version: build,
  };
  expect(parseServiceStatus(JSON.stringify({ ok: true, status }))).toEqual({
    installed: true,
    source: 'app',
    activeTasks: 1,
    healthy: true,
    version: build,
  });
});

test('parseServiceStatus treats a stopped host as unhealthy with no version and no tasks', () => {
  const stopped = { installed: true, running: false, source: 'app', health: null, version: null };
  expect(parseServiceStatus(JSON.stringify({ ok: true, status: stopped }))).toEqual({
    installed: true,
    source: 'app',
    activeTasks: 0,
    healthy: false,
    version: null,
  });
});

test('an unresponsive running host or an unknown task count cannot prove it is idle', () => {
  const status = { installed: true, running: true, source: 'app', version: build };
  for (const health of [null, { ok: true }, { ok: true, activeTasks: -1 }, { ok: true, activeTasks: '0' }]) {
    const parsed = parseServiceStatus(JSON.stringify({ ok: true, status: { ...status, health } }));
    expect(localInstallProblems(parsed).join('')).toContain('任务数');
  }
});

test('parseServiceStatus surfaces the CLI error and refuses an unexpected shape', () => {
  expect(() => parseServiceStatus(JSON.stringify({ ok: false, error: '请不要用 sudo' }))).toThrow('请不要用 sudo');
  expect(() => parseServiceStatus(JSON.stringify({ ok: true, status: { installed: true } }))).toThrow('installed 或 source');
  expect(() => parseServiceStatus('[]')).toThrow('不是对象');
});

test('the backup goes where the desktop updater keeps its previous-app copy', () => {
  expect(updatesRoot('/Users/me')).toBe('/Users/me/Library/Application Support/Dailybot Updates');
});

test('local versions advance past tags, the installed bundle and the rollback copy on the same Shanghai day', () => {
  const now = new Date('2026-10-26T16:00:00Z');
  const tags = ['v0.20261027.3'];
  expect(nextLocalVersion(now, tags, ['0.20261026.40'])).toBe('0.20261027.4');
  expect(nextLocalVersion(now, tags, ['0.20261027.9', '0.20261027.8'])).toBe('0.20261027.10');
  expect(nextLocalVersion(now, tags, ['0.20261027.2', '0.20261027.10'])).toBe('0.20261027.11');
  expect(nextLocalVersion(now, [], ['0.20261026.5'])).toBe('0.20261027.0');
});

test('local builds refuse stale, malformed or lower versions before replacing the client', () => {
  const now = new Date('2026-10-27T12:00:00Z');
  for (const installed of ['0.20261028.0', '1.0.0', 'dev', '0.20261027.01']) {
    expect(() => nextLocalVersion(now, [], [installed])).toThrow('版本');
  }
  expect(() => assertLocalUpgrade('0.20261027.8', ['0.20261027.8'])).toThrow('版本');
  expect(() => assertLocalUpgrade('0.20261027.8', ['0.20261027.7', '0.20261027.10'])).toThrow('版本');
  expect(() => nextLocalVersion(now, ['v0.20261027.9007199254740991'], ['0.20261027.1'])).toThrow('版本');
});

test('local builds require the production feed and cache as electron-updater reads them', () => {
  const channel = [
    'owner: lighters', 'repo: Dailybot-Releases', 'provider: github', 'private: false',
    'updaterCacheDirName: dailybot-desktop-updater',
  ].join('\n');
  expect(() => assertUpdateChannel(channel)).not.toThrow();
  for (const invalid of [
    '', 'invalid: [', channel.replace('lighters', 'another'), channel.replace('-Releases', ''),
    channel.replace('github', 'generic'), channel.replace('false', 'true'), channel.replace('false', '"false"'),
    channel.replace('dailybot-desktop-updater', '../other'), channel.split('\n').slice(0, -1).join('\n'),
    `${channel}\nhost: other.example`, `${channel}\nrepo: other`,
  ]) {
    expect(() => assertUpdateChannel(invalid)).toThrow('app-update.yml');
  }
});
