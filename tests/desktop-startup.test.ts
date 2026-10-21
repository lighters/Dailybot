import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceError, ServiceManager, type ServiceStatus } from '../src/service/manager';
import {
  appendClientLog,
  hostErrorText,
  probeHealth,
  sameInstall,
  serviceManager,
  shellIdentity,
  waitHealthy,
  type HealthSummary,
} from '../desktop/electron/src/host';
import { servicePaths } from '../src/service/paths';
import {
  clientProfileDir,
  decideStartup,
  hostUrl,
  runStartup,
  HOST_START_TIMEOUT_MS,
  type HostState,
  type StartupPorts,
} from '../desktop/electron/src/startup';

const PAYLOAD = '/Applications/Dailybot.app/Contents/Resources/host';
const CUSTOM_DATA_DIR = '/Users/x/Library/Application Support/Dailybot/personal env';

function status(overrides: Partial<ServiceStatus> = {}): ServiceStatus {
  return {
    installed: true,
    running: true,
    pid: 42,
    lastExitCode: null,
    port: 4317,
    dataDir: CUSTOM_DATA_DIR,
    instance: 'ours',
    lan: true,
    source: 'app',
    payloadRoot: PAYLOAD,
    version: null,
    builtVersion: null,
    restartNeeded: false,
    health: null,
    logs: { stdout: '/l/host.log', stderr: '/l/host.err.log' },
    problems: [],
    ...overrides,
  };
}

const healthy = (overrides: Partial<HealthSummary> = {}): HealthSummary => ({
  ok: true,
  version: 'dev',
  activeTasks: null,
  instance: null,
  ...overrides,
});

describe('decideStartup', () => {
  it('needs a move inside a disk image or a translocated copy', () => {
    const dmg = '/Volumes/Dailybot/Dailybot.app/Contents/Resources/host';
    const translocated = '/private/var/folders/xy/T/AppTranslocation/1234/d/Dailybot.app/Contents/Resources/host';
    expect(decideStartup(status(), dmg)).toEqual({ kind: 'needsMove' });
    expect(decideStartup(null, translocated)).toEqual({ kind: 'needsMove' });
  });

  it('installs with defaults when nothing is installed', () => {
    const expected = { kind: 'install', dataDir: null, lan: false };
    expect(decideStartup(status({ installed: false, payloadRoot: null, running: false }), PAYLOAD)).toEqual(expected);
    expect(decideStartup(null, PAYLOAD)).toEqual(expected);
  });

  it('asks before taking over a repo-hosted service and keeps its data directory', () => {
    const repo = status({ source: 'repo', payloadRoot: '/Users/x/Dev/Dailybot' });
    expect(decideStartup(repo, PAYLOAD)).toEqual({ kind: 'confirmTakeover', dataDir: CUSTOM_DATA_DIR, lan: true });
  });

  it('is ready when this payload is installed and running', () => {
    expect(decideStartup(status(), PAYLOAD)).toEqual({ kind: 'ready' });
  });

  it('starts when this payload is installed but stopped', () => {
    expect(decideStartup(status({ running: false }), PAYLOAD)).toEqual({ kind: 'start' });
  });

  it('installs and keeps settings when another app copy hosts', () => {
    const other = status({ payloadRoot: '/Users/x/Downloads/Dailybot.app/Contents/Resources/host' });
    expect(decideStartup(other, PAYLOAD)).toEqual({ kind: 'install', dataDir: CUSTOM_DATA_DIR, lan: true });
  });
});

describe('waitHealthy', () => {
  function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void>; sleeps: number[]; advance: (ms: number) => void } {
    let time = 0;
    const sleeps: number[] = [];
    return {
      now: () => time,
      sleeps,
      advance: (ms) => {
        time += ms;
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
      },
    };
  }

  it('gives up after the timeout and returns nothing when the host never answered', async () => {
    const clock = fakeClock();
    expect(await waitHealthy(async () => null, 1_000, clock.sleep, clock.now)).toBeNull();
    expect(clock.sleeps.every((ms) => ms <= 250)).toBe(true);
    expect(clock.now()).toBe(1_000);
  });

  it('does not stretch the wait when each probe is slow', async () => {
    const clock = fakeClock();
    const probe = async (): Promise<null> => {
      clock.advance(2_000);
      return null;
    };
    expect(await waitHealthy(probe, 30_000, clock.sleep, clock.now)).toBeNull();
    expect(clock.now()).toBeLessThanOrEqual(32_000);
  });

  it('returns the last unhealthy answer on timeout', async () => {
    const unhealthy = healthy({ ok: false });
    const clock = fakeClock();
    expect(await waitHealthy(async () => unhealthy, 500, clock.sleep, clock.now)).toEqual(unhealthy);
  });

  it('returns as soon as the host reports ok', async () => {
    let calls = 0;
    const probe = async (): Promise<HealthSummary> => {
      calls += 1;
      return healthy({ ok: calls >= 2 });
    };
    expect(await waitHealthy(probe, 5_000, async () => {}, () => 0)).toEqual(healthy());
    expect(calls).toBe(2);
  });

  it('ignores another install by letting the probe filter it out', async () => {
    const foreign = healthy({ instance: 'someone-else' });
    const probe = async (): Promise<HealthSummary | null> => (sameInstall(foreign.instance, 'ours') ? foreign : null);
    const clock = fakeClock();
    expect(await waitHealthy(probe, 500, clock.sleep, clock.now)).toBeNull();
  });
});

describe('sameInstall', () => {
  it('rejects only a pair of different names', () => {
    expect(sameInstall('abc', 'abc')).toBe(true);
    expect(sameInstall('someone-else', 'abc')).toBe(false);
    expect(sameInstall(null, 'abc')).toBe(true);
    expect(sameInstall('abc', null)).toBe(true);
  });
});

describe('probeHealth', () => {
  let server: Server | undefined;

  async function serve(statusCode: number, body: string): Promise<number> {
    server = createServer((_request, response) => {
      response.writeHead(statusCode, { 'content-type': 'application/json' });
      response.end(body);
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  }

  afterEach(async () => {
    const closing = server;
    server = undefined;
    if (closing) await new Promise((resolve) => closing.close(resolve));
  });

  it('reads ok, version, activeTasks and instance from a 200 answer', async () => {
    const body = JSON.stringify({ ok: false, version: { version: '0.20261019.1' }, activeTasks: 2, instance: 'abc' });
    expect(await probeHealth(await serve(200, body))).toEqual({
      ok: false,
      version: '0.20261019.1',
      activeTasks: 2,
      instance: 'abc',
    });
  });

  it('reads a missing version as dev and a missing task count as unknown', async () => {
    expect(await probeHealth(await serve(200, '{"ok":true,"version":null}'))).toEqual(healthy());
  });

  it('treats an error status as no answer', async () => {
    expect(await probeHealth(await serve(503, '{"ok":true}'))).toBeNull();
  });

  it('treats a body that is not a health report as no answer', async () => {
    expect(await probeHealth(await serve(200, '"hello"'))).toBeNull();
  });

  it('treats a refused connection as no answer', async () => {
    const port = await serve(200, '{"ok":true}');
    await new Promise((resolve) => server?.close(resolve));
    server = undefined;
    expect(await probeHealth(port)).toBeNull();
  });
});

describe('shellIdentity', () => {
  // Squirrel.Mac and `open -n` relaunch through LaunchServices with the real HOME, so isolation is baked in.
  it('runs a release build with the real home and the default service', () => {
    expect(shellIdentity({ name: 'dailybot-desktop', version: '0.20261022.0' }, '/Users/x')).toEqual({
      home: '/Users/x',
      serviceLabel: 'com.dailybot.host',
      feedUrl: null,
    });
  });

  it('runs an acceptance build under its own home and launchd label', () => {
    expect(shellIdentity({ dailybotAcceptanceHome: '/tmp/acceptance-home' }, '/Users/x')).toEqual({
      home: '/tmp/acceptance-home',
      serviceLabel: 'com.dailybot.host.acceptance',
      feedUrl: null,
    });
  });

  it('lets an acceptance build read updates from a local feed', () => {
    const appPackage = { dailybotAcceptanceHome: '/tmp/a', dailybotAcceptanceFeed: 'http://127.0.0.1:47811/' };
    expect(shellIdentity(appPackage, '/Users/x').feedUrl).toBe('http://127.0.0.1:47811/');
  });

  it('refuses an acceptance home that is not an absolute path', () => {
    for (const value of ['', 'relative/home', 42, null]) {
      expect(() => shellIdentity({ dailybotAcceptanceHome: value }, '/Users/x'), String(value)).toThrow();
    }
  });

  it('refuses a feed outside an acceptance build or away from this Mac', () => {
    expect(() => shellIdentity({ dailybotAcceptanceFeed: 'http://127.0.0.1:47811/' }, '/Users/x')).toThrow();
    for (const feed of ['https://example.com/', 'http://127.0.0.1.example.com/', 'file:///tmp/', 42]) {
      const appPackage = { dailybotAcceptanceHome: '/tmp/a', dailybotAcceptanceFeed: feed };
      expect(() => shellIdentity(appPackage, '/Users/x'), String(feed)).toThrow();
    }
  });
});

describe('clientProfileDir', () => {
  // Electron's default userData is Application Support/<productName>, the host's default data directory.
  it('keeps the browser profile out of the host data directory and the update snapshots', () => {
    const home = '/Users/x';
    const profile = clientProfileDir(home);
    const dataDir = servicePaths(home).dataDir;
    expect(profile).toBe('/Users/x/Library/Application Support/Dailybot Client');
    expect(profile.startsWith(`${dataDir}/`) || profile === dataDir).toBe(false);
    expect(profile.startsWith('/Users/x/Library/Application Support/Dailybot Updates')).toBe(false);
  });
});

describe('hostUrl', () => {
  it('marks the page as running in the desktop shell', () => {
    expect(hostUrl(4317, null)).toBe('http://127.0.0.1:4317/?shell=desktop');
  });

  it('ends with the pending chat when one is waiting', () => {
    expect(hostUrl(4317, 'chat-9')).toBe('http://127.0.0.1:4317/?shell=desktop#open/chat-9');
  });
});

describe('hostErrorText', () => {
  it('shows the message of a service error as is', () => {
    expect(hostErrorText(new ServiceError('端口 4317 已被其他程序占用'))).toBe('端口 4317 已被其他程序占用');
  });

  it('hides anything else behind the unreadable-result text', () => {
    expect(hostErrorText(new Error('ENOENT /Users/x/secret'))).toBe('后台服务程序返回了无法识别的结果');
    expect(hostErrorText('boom')).toBe('后台服务程序返回了无法识别的结果');
  });
});

describe('appendClientLog', () => {
  let sandbox = '';
  afterEach(() => {
    if (sandbox !== '') rmSync(sandbox, { recursive: true, force: true });
    sandbox = '';
  });

  it('creates the log folder and appends time-stamped lines to client.log', () => {
    sandbox = mkdtempSync(join(tmpdir(), 'dailybot-client-log-'));
    const logDir = join(sandbox, 'Library', 'Logs', 'Dailybot');
    appendClientLog(logDir, 'first line', new Date(Date.UTC(2026, 9, 21, 8, 0, 0)));
    appendClientLog(logDir, 'second line', new Date(Date.UTC(2026, 9, 21, 8, 0, 1)));
    expect(readFileSync(join(logDir, 'client.log'), 'utf8')).toBe(
      '2026-10-21T08:00:00.000Z first line\n2026-10-21T08:00:01.000Z second line\n',
    );
  });

  it('never throws when the log cannot be written', () => {
    sandbox = mkdtempSync(join(tmpdir(), 'dailybot-client-log-'));
    const blocked = join(sandbox, 'a file');
    writeFileSync(blocked, 'not a folder');
    expect(() => appendClientLog(blocked, 'line', new Date())).not.toThrow();
  });
});

describe('serviceManager', () => {
  it('builds a ServiceManager for a payload root', () => {
    expect(serviceManager(PAYLOAD, '/Users/x', 'com.dailybot.host')).toBeInstanceOf(ServiceManager);
  });
});

describe('runStartup', () => {
  interface Harness {
    ports: StartupPorts;
    states: HostState[];
    labels: string[];
    opened: number[];
    ready: Array<[number, string | null]>;
    manager: { status: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn> };
    quit: ReturnType<typeof vi.fn>;
    recover: ReturnType<typeof vi.fn>;
  }

  function harness(current: ServiceStatus, overrides: Partial<StartupPorts> = {}, recovered = true): Harness {
    const states: HostState[] = [];
    const labels: string[] = [];
    const opened: number[] = [];
    const ready: Array<[number, string | null]> = [];
    const manager = {
      status: vi.fn(async () => current),
      install: vi.fn(async () => ({ changed: true, imported: false, status: current })),
      start: vi.fn(async () => current),
    };
    let time = 0;
    const quit = vi.fn();
    const recover = vi.fn(async () => recovered);
    const ports: StartupPorts = {
      manager,
      recover,
      confirmTakeover: async () => true,
      probe: async () => healthy({ instance: current.instance }),
      openHost: async (port) => {
        opened.push(port);
      },
      onReady: (port, instance) => ready.push([port, instance]),
      setState: (state) => states.push(state),
      setHostLabel: (label) => labels.push(label),
      quit,
      logDir: '/Users/x/Library/Logs/Dailybot',
      sleep: async (ms) => {
        time += ms;
      },
      now: () => time,
      ...overrides,
    };
    return { ports, states, labels, opened, ready, manager, quit, recover };
  }

  it('opens the host and becomes ready when this install is already running', async () => {
    const run = harness(status());
    await runStartup(PAYLOAD, run.ports);
    expect(run.opened).toEqual([4317]);
    expect(run.ready).toEqual([[4317, 'ours']]);
    expect(run.states.at(-1)).toEqual({ phase: 'ready' });
    expect(run.manager.install).not.toHaveBeenCalled();
    expect(run.manager.start).not.toHaveBeenCalled();
  });

  it('starts a stopped service of this install', async () => {
    const run = harness(status({ running: false }));
    await runStartup(PAYLOAD, run.ports);
    expect(run.manager.start).toHaveBeenCalledTimes(1);
    expect(run.opened).toEqual([4317]);
  });

  it('installs without importing dev data and keeps the data directory', async () => {
    const other = status({ payloadRoot: '/Users/x/Downloads/Dailybot.app/Contents/Resources/host' });
    const run = harness(other);
    await runStartup(PAYLOAD, run.ports);
    expect(run.manager.install).toHaveBeenCalledWith({ lan: true, importChoice: 'skip', dataDir: CUSTOM_DATA_DIR });
  });

  it('quits when the user declines taking over a repo-hosted service', async () => {
    const run = harness(status({ source: 'repo', payloadRoot: '/Users/x/Dev/Dailybot' }), {
      confirmTakeover: async () => false,
    });
    await runStartup(PAYLOAD, run.ports);
    expect(run.quit).toHaveBeenCalledTimes(1);
    expect(run.manager.install).not.toHaveBeenCalled();
    expect(run.opened).toEqual([]);
  });

  it('fails with the not-ready text when the host never answers within the start timeout', async () => {
    let time = 0;
    const run = harness(status(), {
      probe: async () => null,
      sleep: async (ms) => {
        time += ms;
      },
      now: () => time,
    });
    await runStartup(PAYLOAD, run.ports);
    expect(time).toBe(HOST_START_TIMEOUT_MS);
    expect(run.states.at(-1)).toEqual({
      phase: 'failed',
      error: '宿主在 30 秒内没有就绪',
      logDir: '/Users/x/Library/Logs/Dailybot',
    });
    expect(run.labels.at(-1)).toBe('failed');
    expect(run.opened).toEqual([]);
  });

  it('fails with a retryable state and does not report ready when the host page cannot be loaded', async () => {
    const run = harness(status(), {
      openHost: async () => {
        throw new Error('ERR_CONNECTION_REFUSED (-102) loading http://127.0.0.1:4317/');
      },
    });
    await runStartup(PAYLOAD, run.ports);
    expect(run.states.at(-1)).toEqual({
      phase: 'failed',
      error: '无法打开 Dailybot 页面',
      logDir: '/Users/x/Library/Logs/Dailybot',
    });
    expect(run.labels.at(-1)).toBe('failed');
    expect(run.ready).toEqual([]);
  });

  it('names another install when a foreign host holds the port', async () => {
    const run = harness(status(), {
      probe: async (_port, instance) => (instance === null ? healthy({ instance: 'someone-else' }) : null),
    });
    await runStartup(PAYLOAD, run.ports);
    const last = run.states.at(-1);
    expect(last?.phase === 'failed' && last.error).toContain('另一个 Dailybot');
  });

  it('reports a host that started but is unhealthy', async () => {
    const run = harness(status(), { probe: async () => healthy({ ok: false }) });
    await runStartup(PAYLOAD, run.ports);
    expect(run.states.at(-1)).toMatchObject({ phase: 'failed', error: '宿主已启动，但健康检查未通过' });
  });

  it('shows a service error as is and anything else as unreadable', async () => {
    const readable = harness(status());
    readable.manager.status.mockRejectedValue(new ServiceError('服务未安装'));
    await runStartup(PAYLOAD, readable.ports);
    expect(readable.states.at(-1)).toMatchObject({ phase: 'failed', error: '服务未安装' });

    const unreadable = harness(status());
    unreadable.manager.status.mockRejectedValue(new Error('spawn /secret/path ENOENT'));
    await runStartup(PAYLOAD, unreadable.ports);
    expect(unreadable.states.at(-1)).toMatchObject({ phase: 'failed', error: '后台服务程序返回了无法识别的结果' });
    expect(unreadable.labels.at(-1)).toBe('failed');
  });

  it('blocks and does not touch the service inside a disk image', async () => {
    const run = harness(status());
    await runStartup('/Volumes/Dailybot/Dailybot.app/Contents/Resources/host', run.ports);
    expect(run.states.at(-1)).toEqual({ phase: 'blocked', message: '请先把 Dailybot 拖到“应用程序”再打开' });
    expect(run.labels.at(-1)).toBe('running');
  });

  it('does not ask the service anything when recovery is restarting into the old version', async () => {
    const run = harness(status(), {}, false);
    await runStartup(PAYLOAD, run.ports);
    expect(run.recover).toHaveBeenCalledTimes(1);
    expect(run.manager.status).not.toHaveBeenCalled();
    expect(run.opened).toEqual([]);
  });
});
