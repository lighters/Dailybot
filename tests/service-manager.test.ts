import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tryAcquireHostLock } from '../src/app/host-lock.js';
import { instanceId, type HealthReport } from '../src/app/health.js';
import type { RunResult, ServiceRunner } from '../src/service/launchctl.js';
import { ServiceError, ServiceManager, type ServiceDeps } from '../src/service/manager.js';
import { servicePaths } from '../src/service/paths.js';
import { parsePlistConfig } from '../src/service/plist.js';

const PID = 4242;
const BUILD = { version: '0.20261019.0', commit: 'abc1234', builtAt: '2026-10-17T00:00:00.000Z', dirty: false };
const TARGET = 'gui/501/com.dailybot.host';
let pollsAfterBootout = 0;
let stuck = false;
const OK: RunResult = { code: 0, stdout: '', stderr: '' };
const NOT_LOADED: RunResult = { code: 113, stdout: '', stderr: '' };
const LOADED_OUTPUT = `\tstate = running\n\tpid = ${PID}\n\tlast exit code = 0\n`;

let root: string;
let home: string;
let repoRoot: string;
let calls: string[][];
let loaded: boolean;
let portBusy: boolean;
let health: HealthReport | null;
let failBootstrap: number;
let loadedPolls: number;

function fakeRunner(): ServiceRunner {
  return {
    async launchctl(args): Promise<RunResult> {
      calls.push(args);
      if (args[0] === 'bootstrap' && failBootstrap > 0) {
        failBootstrap -= 1;
        return { ...OK, code: 5, stderr: 'Bootstrap failed: 5' };
      }
      if (args[0] === 'bootstrap') loaded = true;
      if (args[0] === 'bootout') {
        loadedPolls = pollsAfterBootout;
        if (pollsAfterBootout === 0) loaded = false;
      }
      if (args[0] === 'print' && loadedPolls > 0) {
        loadedPolls -= 1;
        if (loadedPolls === 0 && !stuck) loaded = false;
      }
      if (args[0] === 'print') return loaded ? { ...OK, stdout: LOADED_OUTPUT } : NOT_LOADED;
      return OK;
    },
  };
}

function deps(overrides: Partial<ServiceDeps> = {}): ServiceDeps {
  return {
    home,
    uid: 501,
    repoRoot,
    nodePath: process.execPath,
    nodeVersion: 'v26.11.1',
    runner: fakeRunner(),
    portInUse: async () => portBusy,
    fetchHealth: async () => health,
    devDataDir: join(repoRoot, '.dailybot'),
    sleep: async () => {},
    ...overrides,
  };
}

const lanOff = { lan: false, importChoice: 'skip' } as const;
const mutating = () => calls.filter((args) => args[0] !== 'print');

function healthWith(commit: string): HealthReport {
  return {
    ok: true,
    reasons: [],
    activeTasks: 0,
    version: { ...BUILD, commit },
    schemaVersion: 1,
    uptimeSec: 5,
    scheduler: { routineTickAt: null, dispatcherTickAt: null },
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dailybot-service-'));
  home = join(root, 'home');
  repoRoot = join(root, 'repo');
  mkdirSync(join(repoRoot, 'dist', 'server', 'app'), { recursive: true });
  mkdirSync(join(repoRoot, 'dist', 'web'), { recursive: true });
  writeFileSync(join(repoRoot, 'dist', 'server', 'app', 'server.js'), '');
  writeFileSync(join(repoRoot, 'dist', 'web', 'index.html'), '');
  writeFileSync(join(repoRoot, 'dist', 'build-info.json'), JSON.stringify(BUILD));
  calls = [];
  loaded = false;
  portBusy = false;
  health = null;
  failBootstrap = 0;
  loadedPolls = 0;
  pollsAfterBootout = 0;
  stuck = false;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('install writes the plist, bootstraps and creates a 0700 data dir and a log dir', async () => {
  const result = await new ServiceManager(deps()).install(lanOff);
  const paths = servicePaths(home);
  expect(result.changed).toBe(true);
  expect(readFileSync(paths.plist, 'utf8')).toContain('DAILYBOT_DATA_DIR');
  expect(mutating()).toEqual([['bootstrap', 'gui/501', paths.plist]]);
  expect(statSync(paths.dataDir).mode & 0o777).toBe(0o700);
  expect(existsSync(paths.logDir)).toBe(true);
});

test('an acceptance label installs its own definition and never targets the default service', async () => {
  const label = 'com.dailybot.host.acceptance';
  const manager = new ServiceManager(deps({ label }));
  await manager.install(lanOff);
  await manager.stop();
  await manager.status();
  const paths = servicePaths(home, label);
  expect(readFileSync(paths.plist, 'utf8')).toContain(`<string>${label}</string>`);
  expect(existsSync(servicePaths(home).plist)).toBe(false);
  expect(calls.length).toBeGreaterThan(0);
  for (const args of calls) expect(args).not.toContain(TARGET);
  expect(calls.flat()).toContain(`gui/501/${label}`);
});

test('repeated install with the same config changes nothing', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  calls = [];
  const second = await manager.install(lanOff);
  expect(second.changed).toBe(false);
  expect(mutating()).toEqual([]);
});

test('reinstall inherits the installed enterprise gateway when the caller supplies no override', async () => {
  const url = 'https://enterprise.example.test';
  await new ServiceManager(deps({ enterpriseGatewayUrl: url })).install(lanOff);
  calls = [];
  const result = await new ServiceManager(deps()).install(lanOff);
  expect(result.changed).toBe(false);
  expect(mutating()).toEqual([]);
  expect(parsePlistConfig(readFileSync(servicePaths(home).plist, 'utf8'))?.enterpriseGatewayUrl).toBe(url);
});

test('desktop payload takeover preserves the installed enterprise gateway and original data directory', async () => {
  const url = 'https://enterprise.example.test';
  await new ServiceManager(deps({ enterpriseGatewayUrl: url })).install(lanOff);
  const payload = join(root, 'Dailybot.app', 'Contents', 'Resources', 'host');
  mkdirSync(join(payload, 'dist', 'server', 'app'), { recursive: true });
  mkdirSync(join(payload, 'dist', 'web'), { recursive: true });
  writeFileSync(join(payload, 'dist', 'server', 'app', 'server.js'), '');
  writeFileSync(join(payload, 'dist', 'web', 'index.html'), '');
  calls = [];
  const result = await new ServiceManager(deps({ repoRoot: payload })).install(lanOff);
  expect(result.changed).toBe(true);
  expect(mutating().map(args => args[0])).toEqual(['bootout', 'bootstrap']);
  const installed = parsePlistConfig(readFileSync(servicePaths(home).plist, 'utf8'));
  expect(installed).toMatchObject({ enterpriseGatewayUrl: url, repoRoot: payload, dataDir: servicePaths(home).dataDir });
});

test('an explicit enterprise gateway override replaces the installed address', async () => {
  await new ServiceManager(deps({ enterpriseGatewayUrl: 'https://old.example.test' })).install(lanOff);
  await new ServiceManager(deps({ enterpriseGatewayUrl: 'https://new.example.test' })).install(lanOff);
  expect(parsePlistConfig(readFileSync(servicePaths(home).plist, 'utf8'))?.enterpriseGatewayUrl)
    .toBe('https://new.example.test');
});

test('an explicitly empty enterprise address remains configured so the host rejects it rather than selecting fixed mode', async () => {
  await new ServiceManager(deps({ enterpriseGatewayUrl: 'https://enterprise.example.test' })).install(lanOff);
  await new ServiceManager(deps({ enterpriseGatewayUrl: '' })).install(lanOff);
  expect(parsePlistConfig(readFileSync(servicePaths(home).plist, 'utf8'))?.enterpriseGatewayUrl).toBe('');
  const repeated = await new ServiceManager(deps()).install(lanOff);
  expect(repeated.changed).toBe(false);
});

test('an explicit null enterprise override clears the installed gateway instead of inheriting it', async () => {
  await new ServiceManager(deps({ enterpriseGatewayUrl: 'https://enterprise.example.test' })).install(lanOff);
  const result = await new ServiceManager(deps({ enterpriseGatewayUrl: null })).install(lanOff);
  expect(result.changed).toBe(true);
  expect(parsePlistConfig(readFileSync(servicePaths(home).plist, 'utf8'))?.enterpriseGatewayUrl).toBeUndefined();
});

test('install with --lan rewrites the plist and restarts', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  portBusy = true;
  calls = [];
  const result = await manager.install({ lan: true, importChoice: 'skip' });
  expect(result.changed).toBe(true);
  expect(readFileSync(servicePaths(home).plist, 'utf8')).toContain('0.0.0.0');
  expect(mutating().map((args) => args[0])).toEqual(['bootout', 'bootstrap']);
});

test('install refuses without build output', async () => {
  await rm(join(repoRoot, 'dist', 'web', 'index.html'));
  await expect(new ServiceManager(deps()).install(lanOff)).rejects.toThrow('请先运行 pnpm build');
});

test('install refuses an old node version', async () => {
  const manager = new ServiceManager(deps({ nodeVersion: 'v24.18.9' }));
  await expect(manager.install(lanOff)).rejects.toThrow('需要 Node 24.19 或更高版本');
});

test('install refuses when the data directory lock is held', async () => {
  const dataDir = servicePaths(home).dataDir;
  mkdirSync(dataDir, { recursive: true });
  const lock = tryAcquireHostLock(dataDir);
  try {
    await expect(new ServiceManager(deps()).install(lanOff)).rejects.toThrow('Dailybot 数据目录已由另一个宿主占用');
  } finally {
    lock?.release();
  }
});

// Issue #2: one install per person. A second macOS user on the same Mac finds 4317 held by the first user's host.
test('a busy 4317 moves the install to the next free port and the status reports it', async () => {
  const manager = new ServiceManager(deps({ portInUse: async port => port === 4317 }));
  const { status } = await manager.install(lanOff);
  // 4318 is pnpm dev's port, so the next one is 4319.
  expect(status.port).toBe(4319);
  expect(readFileSync(servicePaths(home).plist, 'utf8')).toContain('<string>4319</string>');
});

test('install refuses only when every port in the range is busy', async () => {
  portBusy = true;
  await expect(new ServiceManager(deps()).install(lanOff)).rejects.toThrow('端口 4317–4336 都已被其他程序占用');
  expect(mutating()).toEqual([]);
});

test('a reinstall keeps the port the service was given, even once 4317 is free again', async () => {
  let busy = true;
  const manager = new ServiceManager(deps({ portInUse: async port => busy && port === 4317 }));
  await manager.install(lanOff);
  await manager.stop();
  busy = false;
  const again = await manager.install({ ...lanOff, lan: true });
  expect(again.status.port).toBe(4319);
});

test('json install requires an explicit import choice', async () => {
  mkdirSync(join(repoRoot, '.dailybot'));
  const attempt = new ServiceManager(deps()).install({ lan: false, importChoice: 'ask' });
  await expect(attempt).rejects.toThrow(new ServiceError('请使用 --import-dev-data 或 --no-import 明确选择'));
});

test('import copies the dev data and leaves the source untouched', async () => {
  const source = join(repoRoot, '.dailybot');
  mkdirSync(source);
  writeFileSync(join(source, 'product.sqlite'), 'db');
  writeFileSync(join(source, 'credentials.json'), '{}');
  const result = await new ServiceManager(deps()).install({ lan: false, importChoice: 'import' });
  const target = servicePaths(home).dataDir;
  expect(result.imported).toBe(true);
  expect(readFileSync(join(target, 'product.sqlite'), 'utf8')).toBe('db');
  expect(existsSync(join(target, 'credentials.json'))).toBe(true);
  expect(existsSync(join(source, 'product.sqlite'))).toBe(true);
  expect(existsSync(join(source, 'credentials.json'))).toBe(true);
});

test('import asks through confirmImport when the choice is ask', async () => {
  mkdirSync(join(repoRoot, '.dailybot'));
  const asked: string[] = [];
  const confirmImport = async (source: string) => {
    asked.push(source);
    return false;
  };
  const result = await new ServiceManager(deps({ confirmImport })).install({ lan: false, importChoice: 'ask' });
  expect(asked).toEqual([join(repoRoot, '.dailybot')]);
  expect(result.imported).toBe(false);
});

test('import refuses while pnpm dev holds the dev data directory', async () => {
  const source = join(repoRoot, '.dailybot');
  mkdirSync(source);
  const lock = tryAcquireHostLock(source);
  try {
    const attempt = new ServiceManager(deps()).install({ lan: false, importChoice: 'import' });
    await expect(attempt).rejects.toThrow('请先停止正在使用 .dailybot 的 pnpm dev');
  } finally {
    lock?.release();
  }
});

test('uninstall boots out and removes the plist but keeps data and logs', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  const paths = servicePaths(home);
  const result = await manager.uninstall();
  expect(result).toEqual({ removed: true, dataDir: paths.dataDir, logDir: paths.logDir });
  expect(existsSync(paths.plist)).toBe(false);
  expect(existsSync(paths.dataDir)).toBe(true);
  expect(existsSync(paths.logDir)).toBe(true);
  expect(calls.some((args) => args[0] === 'bootout')).toBe(true);
});

test('uninstall reports the installed custom data directory', async () => {
  const manager = new ServiceManager(deps());
  const personal = join(home, 'Library', 'Application Support', 'Dailybot', 'personal env');
  await manager.install({ ...lanOff, dataDir: personal });
  expect((await manager.uninstall()).dataDir).toBe(personal);
  expect(existsSync(personal)).toBe(true);
});

test('status reports running state, version and restart-needed', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  health = healthWith('old0000');
  const status = await manager.status();
  expect(status).toMatchObject({ installed: true, running: true, pid: PID, port: 4317, lan: false, restartNeeded: true });
  expect(status.builtVersion).toEqual(BUILD);
  expect(status.version?.commit).toBe('old0000');
  expect(status.problems).toEqual([]);
});

test('status asks for restart when only the version differs', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  health = { ...healthWith(BUILD.commit), version: { ...BUILD, version: '0.20261018.0' } };
  expect((await manager.status()).restartNeeded).toBe(true);
});

test('status does not throw when nothing is installed', async () => {
  const status = await new ServiceManager(deps()).status();
  expect(status).toMatchObject({ installed: false, running: false, health: null, restartNeeded: false });
});

test('status reports missing node or repo paths', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  await rm(join(repoRoot, 'dist', 'server', 'app', 'server.js'));
  const status = await manager.status();
  expect(status.problems).toEqual(['服务定义中的路径已失效，请重新运行 pnpm service install']);
});

test('stop uses bootout and restart uses kickstart -k', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  calls = [];
  await manager.restart();
  expect(mutating()).toEqual([['kickstart', '-k', TARGET]]);
  calls = [];
  await manager.stop();
  expect(mutating()).toEqual([['bootout', TARGET]]);
  await expect(manager.restart()).rejects.toThrow('服务未安装');
});

test('start refuses when the plist does not exist', async () => {
  await expect(new ServiceManager(deps()).start()).rejects.toThrow('服务未安装，请先运行 pnpm service install');
});

test('an existing empty data directory still allows the import', async () => {
  const source = join(repoRoot, '.dailybot');
  mkdirSync(source);
  writeFileSync(join(source, 'product.sqlite'), 'db');
  const target = servicePaths(home).dataDir;
  mkdirSync(target, { recursive: true });
  const result = await new ServiceManager(deps()).install({ lan: false, importChoice: 'import' });
  expect(result.imported).toBe(true);
  expect(readFileSync(join(target, 'product.sqlite'), 'utf8')).toBe('db');
});

test('a second identical install bootstraps after the first bootstrap failed', async () => {
  const manager = new ServiceManager(deps());
  failBootstrap = 1;
  await expect(manager.install(lanOff)).rejects.toThrow('launchctl');
  const second = await manager.install(lanOff);
  expect(second.changed).toBe(true);
  expect(second.status.running).toBe(true);
});

test('a failed import copy leaves no partial data directory behind', async () => {
  const source = join(repoRoot, '.dailybot');
  mkdirSync(source);
  writeFileSync(join(source, 'product.sqlite'), 'db');
  writeFileSync(join(source, 'secret.bin'), 'x');
  chmodSync(join(source, 'secret.bin'), 0o000);
  const target = servicePaths(home).dataDir;
  try {
    await expect(new ServiceManager(deps()).install({ lan: false, importChoice: 'import' })).rejects.toThrow();
  } finally {
    chmodSync(join(source, 'secret.bin'), 0o600);
  }
  expect(existsSync(target)).toBe(false);
  expect(readdirSync(join(target, '..')).filter((name) => name.includes('importing'))).toEqual([]);
});

test('import does not copy the host lock files', async () => {
  const source = join(repoRoot, '.dailybot');
  mkdirSync(source);
  writeFileSync(join(source, 'product.sqlite'), 'db');
  writeFileSync(join(source, 'host-lock.sqlite'), '');
  writeFileSync(join(source, 'host-lock.sqlite-journal'), '');
  await new ServiceManager(deps()).install({ lan: false, importChoice: 'import' });
  expect(readdirSync(servicePaths(home).dataDir).sort()).toEqual(['product.sqlite']);
});

test('install waits for bootout to finish before bootstrapping', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  portBusy = true;
  pollsAfterBootout = 3;
  calls = [];
  await manager.install({ lan: true, importChoice: 'skip' });
  const names = calls.map((args) => args[0]);
  expect(names.indexOf('bootstrap')).toBeGreaterThan(names.indexOf('bootout') + 2);
});

test('install reports a service that never stops', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  portBusy = true;
  pollsAfterBootout = 1;
  stuck = true;
  await expect(manager.install({ lan: true, importChoice: 'skip' })).rejects.toThrow('服务未能停止，请稍后重试');
});

test('missing build output is reported before a held data lock', async () => {
  await rm(join(repoRoot, 'dist', 'web', 'index.html'));
  const dataDir = servicePaths(home).dataDir;
  mkdirSync(dataDir, { recursive: true });
  const lock = tryAcquireHostLock(dataDir);
  try {
    await expect(new ServiceManager(deps()).install(lanOff)).rejects.toThrow('请先运行 pnpm build');
  } finally {
    lock?.release();
  }
});

test('unchanged config with a busy port while loaded changes nothing', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  portBusy = true;
  calls = [];
  expect((await manager.install(lanOff)).changed).toBe(false);
  expect(mutating()).toEqual([]);
});

test('every port being busy is reported before a held data lock', async () => {
  const dataDir = servicePaths(home).dataDir;
  mkdirSync(dataDir, { recursive: true });
  const lock = tryAcquireHostLock(dataDir);
  portBusy = true;
  try {
    await expect(new ServiceManager(deps()).install(lanOff)).rejects.toThrow('端口 4317–4336 都已被其他程序占用');
  } finally {
    lock?.release();
  }
});

test('stop waits for the service to unload', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  pollsAfterBootout = 3;
  const status = await manager.stop();
  expect(status.running).toBe(false);
});

test('stop reports a service that never stops', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  pollsAfterBootout = 1;
  stuck = true;
  await expect(manager.stop()).rejects.toThrow('服务未能停止，请稍后重试');
});

test('uninstall waits for unload so an immediate install bootstraps again', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  pollsAfterBootout = 3;
  await manager.uninstall();
  calls = [];
  const result = await manager.install(lanOff);
  expect(result.changed).toBe(true);
  expect(mutating().map((args) => args[0])).toEqual(['bootstrap']);
});

test('a held data lock is tolerated while the service itself runs', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  const lock = tryAcquireHostLock(servicePaths(home).dataDir);
  portBusy = true;
  try {
    expect((await manager.install({ lan: true, importChoice: 'skip' })).changed).toBe(true);
  } finally {
    lock?.release();
  }
});

test('install with a different --data-dir still probes that directory\u2019s lock while the old service runs', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  const personal = join(home, 'personal');
  mkdirSync(personal, { recursive: true });
  const lock = tryAcquireHostLock(personal);
  try {
    await expect(manager.install({ ...lanOff, dataDir: personal })).rejects.toThrow('Dailybot 数据目录已由另一个宿主占用');
  } finally {
    lock?.release();
  }
  const switched = await manager.install({ ...lanOff, dataDir: personal });
  expect(switched.changed).toBe(true);
  expect(switched.status.dataDir).toBe(personal);
});


function seedPayload(payloadRoot: string): void {
  mkdirSync(join(payloadRoot, 'dist', 'server', 'app'), { recursive: true });
  mkdirSync(join(payloadRoot, 'dist', 'web'), { recursive: true });
  writeFileSync(join(payloadRoot, 'dist', 'server', 'app', 'server.js'), '');
  writeFileSync(join(payloadRoot, 'dist', 'web', 'index.html'), '');
}

test('status reports app source for a bundled payload root', async () => {
  const bundled = join(root, 'Dailybot.app', 'Contents', 'Resources', 'host');
  seedPayload(bundled);
  const manager = new ServiceManager(deps({ repoRoot: bundled }));
  await manager.install(lanOff);
  expect((await manager.status()).source).toBe('app');
});

test('status reports the payload root the installed service runs from', async () => {
  const bundled = join(root, 'Dailybot.app', 'Contents', 'Resources', 'host');
  seedPayload(bundled);
  await new ServiceManager(deps({ repoRoot: bundled })).install(lanOff);
  expect((await new ServiceManager(deps()).status()).payloadRoot).toBe(bundled);
});

test('status reports no payload root when the service is not installed', async () => {
  expect((await new ServiceManager(deps()).status()).payloadRoot).toBeNull();
});

test('status reports repo source for a checkout', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  expect((await manager.status()).source).toBe('repo');
});

// Issue #2: ports are machine-wide, so the host answering on this install's port may belong to another macOS user.
test('a host from another install on our port is reported as foreign, not as our service', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  const ours = instanceId(servicePaths(home).dataDir);
  health = { ...healthWith('old0000'), instance: 'someone-elses-host' };
  const foreign = await manager.status();
  expect(foreign.instance).toBe(ours);
  expect(foreign.health).toBeNull();
  expect(foreign.version).toBeNull();
  expect(foreign.restartNeeded).toBe(false);
  expect(foreign.problems.join('')).toContain('另一个 Dailybot');

  health = { ...healthWith('old0000'), instance: ours };
  const own = await manager.status();
  expect(own.health?.instance).toBe(ours);
  expect(own.restartNeeded).toBe(true);
  expect(own.problems).toEqual([]);
});

test('a host from before instances existed is still trusted as before', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  health = healthWith(BUILD.commit);
  const status = await manager.status();
  expect(status.health).not.toBeNull();
  expect(status.problems).toEqual([]);
});

test('a previous port that became busy moves back to the first free one and says so', async () => {
  let busy = new Set([4317]);
  const manager = new ServiceManager(deps({ portInUse: async port => busy.has(port) }));
  await manager.install(lanOff);
  await manager.stop();
  busy = new Set([4319]);
  const moved = await manager.install({ ...lanOff, lan: true });
  expect(moved.status.port).toBe(4317);
  expect(moved.previousPort).toBe(4319);
});

test('the next free port is taken when the first ones are busy too', async () => {
  const manager = new ServiceManager(deps({ portInUse: async port => port === 4317 || port === 4319 }));
  expect((await manager.install(lanOff)).status.port).toBe(4320);
});

test('a previous port outside the range or on the dev port is not kept', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  await manager.stop();
  const plist = servicePaths(home).plist;
  writeFileSync(plist, readFileSync(plist, 'utf8').replace('<string>4317</string>', '<string>4318</string>'));
  expect((await manager.install({ ...lanOff, lan: true })).status.port).toBe(4317);
});

test('start moves a stopped service off a port that something else took', async () => {
  let busy = false;
  const manager = new ServiceManager(deps({ portInUse: async port => busy && port === 4317 }));
  await manager.install(lanOff);
  await manager.stop();
  busy = true;
  const started = await manager.start();
  expect(started.port).toBe(4319);
  expect(readFileSync(servicePaths(home).plist, 'utf8')).toContain('<string>4319</string>');
});

test('restart refuses while the host has work queued or running, unless forced; stop still works for the updater', async () => {
  const manager = new ServiceManager(deps());
  await manager.install(lanOff);
  health = { ...healthWith(BUILD.commit), activeTasks: 2 };
  const before = mutating().length;
  await expect(manager.restart()).rejects.toThrow('2 项任务');
  expect(mutating().length).toBe(before);
  await manager.restart({ force: true });
  expect(mutating().at(-1)?.[0]).toBe('kickstart');
  health = healthWith(BUILD.commit);
  await manager.restart();
  expect(mutating().at(-1)?.[0]).toBe('kickstart');
  health = { ...healthWith(BUILD.commit), activeTasks: 1 };
  await manager.stop();
  expect(mutating().at(-1)?.[0]).toBe('bootout');
});
