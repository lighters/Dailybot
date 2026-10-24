import { afterEach, beforeEach, expect, test } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runServiceCli } from '../src/service/cli.js';
import type { ServiceDeps } from '../src/service/manager.js';
import { parseHealthReport } from '../src/app/health.js';
import { servicePaths } from '../src/service/paths.js';

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dailybot-service-cli-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function makeDeps(): ServiceDeps {
  return {
    home,
    uid: 501,
    repoRoot: join(home, 'repo'),
    nodePath: process.execPath,
    nodeVersion: 'v24.19.0',
    runner: { launchctl: async () => ({ code: 113, stdout: '', stderr: '' }) },
    portInUse: async () => false,
    fetchHealth: async () => null,
    devDataDir: join(home, 'repo', '.dailybot'),
  };
}

async function run(argv: string[], deps: ServiceDeps = makeDeps()): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  const code = await runServiceCli(argv, deps, { out: (text) => lines.push(text), isTTY: false });
  return { code, text: lines.join('\n') };
}

test('status --json prints one JSON object with ok true', async () => {
  const result = await run(['status', '--json']);
  const parsed = JSON.parse(result.text) as { ok: boolean; status: { installed: boolean; port: number } };
  expect(result.code).toBe(0);
  expect(parsed.ok).toBe(true);
  expect(parsed.status.installed).toBe(false);
  expect(parsed.status.port).toBe(4317);
});

test('status prints one labelled line per fact', async () => {
  const result = await run(['status']);
  expect(result.code).toBe(0);
  expect(result.text).toContain('安装：否');
  expect(result.text).toContain('运行：否');
  expect(result.text).toContain('端口：4317');
  expect(result.text).toContain('日志：');
});

test('errors return non-zero and print { ok: false, error } in json mode', async () => {
  const result = await run(['restart', '--json']);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.text)).toEqual({ ok: false, error: '服务未安装' });
});

test('unexpected errors are reported with a readable prefix', async () => {
  const deps = makeDeps();
  deps.runner = {
    launchctl: async () => {
      throw new Error('spawn failed');
    },
  };
  const result = await run(['stop'], deps);
  expect(result.code).toBe(1);
  expect(result.text).toBe('服务命令执行失败：spawn failed');
});

test('unknown subcommand prints usage and exits with 2', async () => {
  const result = await run(['frobnicate']);
  expect(result.code).toBe(2);
  expect(result.text).toContain('用法');
});

test('unknown option prints usage and exits with 2', async () => {
  const result = await run(['status', '--bogus']);
  expect(result.code).toBe(2);
  expect(result.text).toContain('用法');
});

test('logs --lines limits output', async () => {
  const paths = servicePaths(home);
  mkdirSync(paths.logDir, { recursive: true });
  writeFileSync(paths.stdoutLog, 'a\nb\nc\nd\n');
  writeFileSync(paths.stderrLog, 'e1\ne2\n');
  const result = await run(['logs', '--lines', '2']);
  expect(result.code).toBe(0);
  expect(result.text).toContain('c\nd');
  expect(result.text).not.toContain('b');
  expect(result.text).toContain('e1\ne2');
});

test('logs rejects a non-numeric line count with usage', async () => {
  const result = await run(['logs', '--lines', 'x']);
  expect(result.code).toBe(2);
});

test('non-tty install without import flag fails with the explicit-choice message', async () => {
  const repo = join(home, 'repo');
  mkdirSync(join(repo, 'dist', 'server', 'app'), { recursive: true });
  mkdirSync(join(repo, 'dist', 'web'), { recursive: true });
  writeFileSync(join(repo, 'dist', 'server', 'app', 'server.js'), '');
  writeFileSync(join(repo, 'dist', 'web', 'index.html'), '');
  mkdirSync(join(repo, '.dailybot'), { recursive: true });
  const result = await run(['install'], makeDeps());
  expect(result.code).toBe(1);
  expect(result.text).toBe('请使用 --import-dev-data 或 --no-import 明确选择');
});

test('a successful import warns that the copy shares the model credentials', async () => {
  const repo = join(home, 'repo');
  mkdirSync(join(repo, 'dist', 'server', 'app'), { recursive: true });
  mkdirSync(join(repo, 'dist', 'web'), { recursive: true });
  writeFileSync(join(repo, 'dist', 'server', 'app', 'server.js'), '');
  writeFileSync(join(repo, 'dist', 'web', 'index.html'), '');
  mkdirSync(join(repo, '.dailybot'), { recursive: true });
  writeFileSync(join(repo, '.dailybot', 'product.sqlite'), 'x');
  const deps = makeDeps();
  deps.runner = { launchctl: async (args) => ({ code: args[0] === 'bootstrap' ? 0 : 113, stdout: '', stderr: '' }) };
  const result = await run(['install', '--import-dev-data'], deps);
  expect(result.code).toBe(0);
  expect(result.text).toContain('已复制开发数据到服务数据目录');
  expect(result.text).toContain('复制的数据包含模型授权。不要在 pnpm dev 中同时使用真实模型或 Routine，或在其中一个里重新登录模型。');
});

test('install rejects conflicting import flags with usage', async () => {
  const result = await run(['install', '--import-dev-data', '--no-import']);
  expect(result.code).toBe(2);
});

const validReport = {
  ok: true,
  reasons: [],
  version: { version: '0.20261019.0', commit: 'abc1234', builtAt: '2026-10-17T09:00:00.000Z', dirty: false },
  activeTasks: 2,
  schemaVersion: 7,
  uptimeSec: 12,
  scheduler: { routineTickAt: null, dispatcherTickAt: '2026-10-17T10:00:00.000Z' },
};

test('parseHealthReport accepts a valid report and rejects malformed bodies', () => {
  expect(parseHealthReport(validReport)).toEqual(validReport);
  expect(parseHealthReport({ ...validReport, version: null })?.version).toBeNull();
  expect(parseHealthReport({})).toBeNull();
  expect(parseHealthReport(null)).toBeNull();
  expect(parseHealthReport({ ...validReport, version: { commit: 1, builtAt: 'x', dirty: false } })).toBeNull();
  expect(parseHealthReport({ ...validReport, reasons: [1] })).toBeNull();
  expect(parseHealthReport({ ...validReport, scheduler: { routineTickAt: 1, dispatcherTickAt: null } })).toBeNull();
});

test('status marks a build with uncommitted changes as dirty', async () => {
  const deps = makeDeps();
  deps.runner = { launchctl: async () => ({ code: 0, stdout: 'pid = 42\n', stderr: '' }) };
  deps.fetchHealth = async () => ({ ...validReport, version: { ...validReport.version, dirty: true } });
  const result = await run(['status'], deps);
  expect(result.text).toContain('版本：0.20261019.0 · abc1234（构建于 2026-10-17T09:00:00.000Z），含未提交改动');
});

test('status shows the last exit code when loaded but not running', async () => {
  const deps = makeDeps();
  deps.runner = { launchctl: async () => ({ code: 0, stdout: '\tlast exit code = 78\n', stderr: '' }) };
  const text = await run(['status'], deps);
  expect(text.text).toContain('上次退出码：78');
  const json = await run(['status', '--json'], deps);
  expect((JSON.parse(json.text) as { status: { lastExitCode: number } }).status.lastExitCode).toBe(78);
});

test('status hides the exit code while the service runs', async () => {
  const deps = makeDeps();
  deps.runner = { launchctl: async () => ({ code: 0, stdout: 'pid = 42\nlast exit code = 0\n', stderr: '' }) };
  expect((await run(['status'], deps)).text).not.toContain('上次退出码');
});

test('status --json emits pid null when not running', async () => {
  const result = await run(['status', '--json']);
  expect(result.text).toContain('"pid":null');
});

test('refuses to run as root', async () => {
  const result = await run(['status', '--json'], { ...makeDeps(), uid: 0 });
  expect(result.code).toBe(1);
  expect(JSON.parse(result.text)).toEqual({ ok: false, error: '请不要用 sudo 或 root 运行 pnpm service' });
});

test('status shows no health when the health body is invalid', async () => {
  const deps = makeDeps();
  deps.runner = { launchctl: async () => ({ code: 0, stdout: 'pid = 42\n', stderr: '' }) };
  deps.fetchHealth = async () => parseHealthReport({});
  const result = await run(['status'], deps);
  expect(result.code).toBe(0);
  expect(result.text).toContain('健康：无');
});

test('install --data-dir points the service at another data directory', async () => {
  const deps = makeDeps();
  mkdirSync(join(deps.repoRoot, 'dist', 'server', 'app'), { recursive: true });
  mkdirSync(join(deps.repoRoot, 'dist', 'web'), { recursive: true });
  writeFileSync(join(deps.repoRoot, 'dist', 'server', 'app', 'server.js'), '');
  writeFileSync(join(deps.repoRoot, 'dist', 'web', 'index.html'), '');
  deps.runner = { launchctl: async args => ({ code: args[0] === 'bootstrap' ? 0 : 113, stdout: '', stderr: '' }) };
  const personal = join(home, 'Dailybot', 'personal');
  const result = await run(['install', '--no-import', '--data-dir', personal, '--json'], deps);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.text).status.dataDir).toBe(personal);
  const plist = readFileSync(servicePaths(home).plist, 'utf8');
  expect(plist).toContain(`<string>${personal}</string>`);
  expect(existsSync(personal)).toBe(true);
  const relative = await run(['install', '--no-import', '--data-dir', 'relative/dir'], deps);
  expect(relative.code).toBe(2);
});

test('status text shows who owns the service', async () => {
  const repoText = await run(['status']);
  expect(repoText.text).toContain('托管方：仓库');
  const bundled = makeDeps();
  bundled.repoRoot = join(home, 'Dailybot.app', 'Contents', 'Resources', 'host');
  const appText = await run(['status'], bundled);
  expect(appText.text).toContain('托管方：客户端');
});

test('a client-hosted service says a repo build needs a release, not a restart', async () => {
  const bundled = makeDeps();
  bundled.repoRoot = join(home, 'Dailybot.app', 'Contents', 'Resources', 'host');
  bundled.runner = { launchctl: async () => ({ code: 0, stdout: 'pid = 42\n', stderr: '' }) };
  bundled.fetchHealth = async () => validReport;
  mkdirSync(join(bundled.repoRoot, 'dist'), { recursive: true });
  writeFileSync(join(bundled.repoRoot, 'dist', 'build-info.json'), JSON.stringify({
    version: '0.20261019.0', commit: 'def5678', builtAt: '2026-10-18T09:00:00.000Z', dirty: false,
  }));
  const result = await run(['status'], bundled);
  expect(result.text).toContain('托管方：客户端');
  expect(result.text).not.toContain('运行 pnpm service restart');
  expect(result.text).toContain('新代码要经 pnpm release 发布后随客户端更新');
});

test('--force is accepted by restart only', async () => {
  expect((await run(['stop', '--force'])).code).toBe(2);
  expect((await run(['start', '--force'])).code).toBe(2);
  expect((await run(['status', '--force'])).code).toBe(2);
});
