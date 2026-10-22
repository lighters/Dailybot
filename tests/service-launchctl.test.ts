import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { launchctlArgs, parseLaunchctlPrint } from '../src/service/launchctl.js';
import { rotateLog, tailLines } from '../src/service/logs.js';

const PLIST = '/Users/a/Library/LaunchAgents/com.dailybot.host.plist';

const RUNNING_OUTPUT = `gui/501/com.dailybot.host = {
\tactive count = 1
\tpath = ${PLIST}
\ttype = LaunchAgent
\tstate = running

\tprogram = /opt/homebrew/bin/node
\tdefault environment = {
\t\tPATH => /usr/bin:/bin:/usr/sbin:/sbin
\t}
\trunatload = 1
\tpid = 12345
\timmediate reason = inefficient
\tlast exit code = 0
}
`;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-launchctl-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('launchctl args target an acceptance label instead of the default service', () => {
  const label = 'com.dailybot.host.acceptance';
  expect(launchctlArgs('bootout', 501, PLIST, label)).toEqual(['bootout', `gui/501/${label}`]);
  expect(launchctlArgs('kickstart', 501, PLIST, label)).toEqual(['kickstart', '-k', `gui/501/${label}`]);
  expect(launchctlArgs('print', 501, PLIST, label)).toEqual(['print', `gui/501/${label}`]);
});

test('launchctl args per action', () => {
  expect(launchctlArgs('bootstrap', 501, PLIST)).toEqual(['bootstrap', 'gui/501', PLIST]);
  expect(launchctlArgs('bootout', 501, PLIST)).toEqual(['bootout', 'gui/501/com.dailybot.host']);
  expect(launchctlArgs('kickstart', 501, PLIST)).toEqual(['kickstart', '-k', 'gui/501/com.dailybot.host']);
  expect(launchctlArgs('print', 501, PLIST)).toEqual(['print', 'gui/501/com.dailybot.host']);
});

test('launchctl args are passed as argv items', () => {
  const spaced = '/Users/a b/Library/LaunchAgents/com.dailybot.host.plist';
  expect(launchctlArgs('bootstrap', 501, spaced)).toEqual(['bootstrap', 'gui/501', spaced]);
});

test('parseLaunchctlPrint reads running and unloaded states', () => {
  expect(parseLaunchctlPrint({ code: 0, stdout: RUNNING_OUTPUT, stderr: '' })).toEqual({
    loaded: true,
    pid: 12345,
    lastExitCode: 0,
  });
  const waiting = RUNNING_OUTPUT.replace('\tpid = 12345\n', '').replace('last exit code = 0', 'last exit code = 1');
  expect(parseLaunchctlPrint({ code: 0, stdout: waiting, stderr: '' })).toEqual({
    loaded: true,
    pid: undefined,
    lastExitCode: 1,
  });
  const missing = { code: 113, stdout: '', stderr: 'Could not find service "com.dailybot.host" in domain for user gui: 501' };
  expect(parseLaunchctlPrint(missing)).toEqual({ loaded: false, pid: undefined, lastExitCode: undefined });
});

test('rotateLog renames above the threshold and overwrites the previous .1', async () => {
  const log = join(dir, 'host.log');
  await writeFile(`${log}.1`, 'old generation');
  await writeFile(log, 'x'.repeat(20));
  expect(rotateLog(log, 10)).toBe(true);
  expect(await readFile(`${log}.1`, 'utf8')).toBe('x'.repeat(20));
  await expect(stat(log)).rejects.toThrow();
});

test('rotateLog leaves small or missing files alone', async () => {
  const log = join(dir, 'host.log');
  expect(rotateLog(log, 10)).toBe(false);
  await writeFile(log, 'tiny');
  expect(rotateLog(log, 10)).toBe(false);
  expect(await readFile(log, 'utf8')).toBe('tiny');
  await expect(stat(`${log}.1`)).rejects.toThrow();
});

test('tailLines returns the last N lines', async () => {
  const log = join(dir, 'host.log');
  await writeFile(log, 'a\nb\nc\nd\n');
  expect(tailLines(log, 2)).toEqual(['c', 'd']);
  expect(tailLines(log, 10)).toEqual(['a', 'b', 'c', 'd']);
  expect(tailLines(join(dir, 'missing.log'), 3)).toEqual([]);
});
