import { expect, test } from 'vitest';
import {
  PROBLEM_NOT_INSTALLED,
  PROBLEM_REPO_HOSTED,
  busyHost,
  installedBuildMatches,
  localInstallProblems,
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

test('parseServiceStatus surfaces the CLI error and refuses an unexpected shape', () => {
  expect(() => parseServiceStatus(JSON.stringify({ ok: false, error: '请不要用 sudo' }))).toThrow('请不要用 sudo');
  expect(() => parseServiceStatus(JSON.stringify({ ok: true, status: { installed: true } }))).toThrow('installed 或 source');
  expect(() => parseServiceStatus('[]')).toThrow('不是对象');
});

test('the backup goes where the desktop updater keeps its previous-app copy', () => {
  expect(updatesRoot('/Users/me')).toBe('/Users/me/Library/Application Support/Dailybot Updates');
});
