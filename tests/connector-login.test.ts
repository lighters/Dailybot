import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LoginView } from '../src/connectors/framework/login.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';
import { loginPlugin, processPlugin } from './fixtures/process-connector.js';

// Node itself can take seconds to start on a loaded machine.
const WAIT_MS = 10_000;
const POLL_MS = 20;
const SHORT_TIMEOUT_MS = 1_500;

let dir: string;
let store: ProductStore;
let connectors: ConnectorService;
const rootDir = () => join(dir, 'connector-state', 'scan');
const stateDir = () => {
  const generations = join(rootDir(), 'generations');
  if (!existsSync(generations)) return rootDir();
  const dirs = readdirSync(generations).map(name => join(generations, name));
  return dirs.sort((a, b) => statSync(b).birthtimeMs - statSync(a).birthtimeMs)[0] ?? rootDir();
};
const open = (timeoutMs?: number) =>
  new ConnectorService(store, new FileCredentials(join(dir, 'credentials.json'), '凭据无法读取'), [loginPlugin, processPlugin], fetch, {
    stateDir: join(dir, 'connector-state'),
    loginPollMs: POLL_MS,
    ...(timeoutMs ? { loginTimeoutMs: timeoutMs } : {}),
  });

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}

const state = (id = 'scan'): LoginView['state'] => connectors.loginView(id).state;
const ended = () => !['starting', 'waiting_for_scan', 'verifying'].includes(state());

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function scenario(name: string): Promise<void> {
  await mkdir(rootDir(), { recursive: true });
  await writeFile(join(rootDir(), 'login-scenario'), name);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-login-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  connectors = open();
});

afterEach(async () => {
  await connectors.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('connector QR login session', () => {
  it('shows the QR the program writes, then verifies and saves the install once the scan is confirmed', async () => {
    expect(connectors.loginView('scan')).toEqual({ state: 'idle', qr: false, qrVersion: 0 });
    const started = await connectors.startLogin('scan', {});
    expect(started.state).toBe('starting');
    await until(() => state() === 'waiting_for_scan', 'the QR');
    const view = connectors.loginView('scan');
    // The 5-minute wait counts from when the program started.
    expect(Date.parse(view.expiresAt ?? '')).toBeGreaterThan(Date.now());
    expect(view.qr).toBe(true);
    const qr = connectors.loginQr('scan');
    expect(qr?.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(connectors.installed('scan')).toBeUndefined();

    await writeFile(join(stateDir(), 'scanned'), '');
    await until(() => state() === 'done', 'the login to finish');
    expect(connectors.installed('scan')).toMatchObject({ status: 'connected', account: { login: 'scanned-user' } });
    // The used QR is gone from memory and from the state directory; the program's login stays.
    expect(connectors.loginQr('scan')).toBeUndefined();
    expect(connectors.loginView('scan').qr).toBe(false);
    expect(existsSync(join(stateDir(), 'login-qr.png'))).toBe(false);
    expect(existsSync(join(stateDir(), 'authorized'))).toBe(true);
  });

  it('runs one login per connector at a time; another connector or a later login may start', async () => {
    await scenario('noqr');
    const both = await Promise.allSettled([connectors.startLogin('scan', {}), connectors.startLogin('scan', {})]);
    expect(both.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(connectors.startLogin('scan', {})).rejects.toMatchObject({ statusCode: 409 });
    await connectors.cancelLogin('scan');
    expect(state()).toBe('cancelled');
    expect((await connectors.startLogin('scan', {})).state).toBe('starting');
  });

  it('cancel kills the program and everything it started, and leaves nothing installed', async () => {
    await scenario('hang');
    await connectors.startLogin('scan', {});
    const grandchild = join(stateDir(), 'grandchild.pid');
    await until(() => existsSync(grandchild) && state() === 'waiting_for_scan', 'the grandchild');
    const pids = [Number(await readFile(join(stateDir(), 'login.pid'), 'utf8')), Number(await readFile(grandchild, 'utf8'))];
    const view = await connectors.cancelLogin('scan');
    expect(view.state).toBe('cancelled');
    expect(view.qr).toBe(false);
    await until(() => pids.every(pid => !alive(pid)), 'the login program and its child to end');
    expect(connectors.installed('scan')).toBeUndefined();
  });

  it('a first login that fails removes the state directory it created; a program exiting 1 is a readable failure', async () => {
    await connectors.startLogin('scan', {});
    await until(() => state() === 'waiting_for_scan', 'the QR');
    // No scenario file: the directory was created by this login. Exit 1 comes from the 'fail' scenario below.
    await connectors.cancelLogin('scan');
    expect(existsSync(stateDir())).toBe(false);

    await scenario('fail');
    await connectors.startLogin('scan', {});
    await until(() => state() === 'waiting_for_scan', 'the QR');
    await writeFile(join(stateDir(), 'scanned'), '');
    await until(ended, 'the failure');
    expect(connectors.loginView('scan')).toMatchObject({ state: 'failed', message: '登录没有完成，请重新扫码（退出码 1）' });
    // That directory existed before the login (the scenario was written into it), so it is kept.
    expect(existsSync(stateDir())).toBe(true);
    expect(connectors.installed('scan')).toBeUndefined();
  });

  it('a program that exits 0 without signing in fails with the verify message and saves nothing', async () => {
    await scenario('unverified');
    await connectors.startLogin('scan', {});
    await until(() => state() === 'waiting_for_scan', 'the QR');
    await writeFile(join(stateDir(), 'scanned'), '');
    await until(ended, 'the check');
    expect(connectors.loginView('scan')).toMatchObject({ state: 'failed', message: 'Scan 还没有登录' });
    expect(connectors.installed('scan')).toBeUndefined();
  });

  it('stops waiting after the timeout and kills the program', async () => {
    await connectors.close();
    connectors = open(SHORT_TIMEOUT_MS);
    await scenario('hang');
    await connectors.startLogin('scan', {});
    await until(() => existsSync(join(stateDir(), 'grandchild.pid')), 'the grandchild');
    const grandchild = Number(await readFile(join(stateDir(), 'grandchild.pid'), 'utf8'));
    await until(ended, 'the timeout');
    expect(connectors.loginView('scan').state).toBe('failed');
    expect(connectors.loginView('scan').message).toContain('等待扫码超过');
    await until(() => !alive(grandchild), 'the grandchild to end');
  });

  it('serves only a complete PNG regular file within the size cap, and a refreshed QR as a new version', async () => {
    await scenario('symlink');
    await connectors.startLogin('scan', {});
    await until(() => existsSync(join(stateDir(), 'login-qr.png')), 'the link');
    await new Promise(resolve => setTimeout(resolve, POLL_MS * 10));
    expect(connectors.loginView('scan')).toMatchObject({ state: 'starting', qr: false });
    await connectors.cancelLogin('scan');

    await scenario('big');
    await connectors.startLogin('scan', {});
    await until(() => existsSync(join(stateDir(), 'login-qr.png')), 'the big file');
    await new Promise(resolve => setTimeout(resolve, POLL_MS * 10));
    expect(connectors.loginQr('scan')).toBeUndefined();
    await connectors.cancelLogin('scan');

    await scenario('refresh');
    await connectors.startLogin('scan', {});
    await until(() => connectors.loginView('scan').qrVersion >= 2, 'the refreshed QR');
    expect(state()).toBe('waiting_for_scan');
  });

  it('removing the connection ends its running login', async () => {
    await scenario('noqr');
    await connectors.startLogin('scan', {});
    await until(() => existsSync(join(stateDir(), 'login.pid')), 'the program');
    const pid = Number(await readFile(join(stateDir(), 'login.pid'), 'utf8'));
    await connectors.uninstall('scan');
    await until(() => !alive(pid), 'the program to end');
    expect(connectors.loginView('scan').state).toBe('idle');
    expect(existsSync(stateDir())).toBe(false);
  });

  it('host close ends a running login; a new service has no session, only what was saved', async () => {
    await scenario('noqr');
    await connectors.startLogin('scan', {});
    await until(() => existsSync(join(stateDir(), 'login.pid')), 'the program');
    const pid = Number(await readFile(join(stateDir(), 'login.pid'), 'utf8'));
    await connectors.close();
    await until(() => !alive(pid), 'the program to end');
    connectors = open();
    expect(connectors.loginView('scan')).toEqual({ state: 'idle', qr: false, qrVersion: 0 });
  });

  it('a program that cannot start is a readable failure, not a server error', async () => {
    const view = await connectors.startLogin('scan', { program: join(dir, 'missing-program') });
    expect(view.state).toBe('starting');
    await until(ended, 'the failure');
    expect(connectors.loginView('scan')).toMatchObject({ state: 'failed' });
    expect(connectors.loginView('scan').message).toContain('找不到连接器程序');
    expect(connectors.loginView('scan').expiresAt).toBeUndefined();
  });

  it('refuses a program path with a control character before anything runs', async () => {
    for (const program of ['/bin/ls\0x', '/bin/l\ns']) {
      await expect(connectors.startLogin('scan', { program })).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(state()).toBe('idle');
    expect(existsSync(stateDir())).toBe(false);
  });

  it('closing the host while a login is starting leaves no program running and refuses new logins', async () => {
    await scenario('noqr');
    const starting = connectors.startLogin('scan', {});
    await connectors.close();
    await starting.catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 500));
    const pidFile = join(stateDir(), 'login.pid');
    if (existsSync(pidFile)) expect(alive(Number(await readFile(pidFile, 'utf8')))).toBe(false);
    await expect(connectors.startLogin('scan', {})).rejects.toMatchObject({ statusCode: 503 });
  });

  it('removing the connection while a login is starting waits for it, then removes the directory', async () => {
    const starting = connectors.startLogin('scan', {});
    await connectors.uninstall('scan');
    await starting.catch(() => undefined);
    expect(existsSync(stateDir())).toBe(false);
    expect(['idle', 'cancelled']).toContain(state());
  });

  it('removes a QR left behind by a host that stopped abruptly', async () => {
    await mkdir(stateDir(), { recursive: true });
    await writeFile(join(stateDir(), 'login-qr.png'), 'stale');
    await connectors.close();
    connectors = open();
    expect(existsSync(join(stateDir(), 'login-qr.png'))).toBe(false);
  });

  it('refuses a connector without a login command, and shows real paths only to this computer', async () => {
    await expect(connectors.startLogin('local', {})).rejects.toMatchObject({ statusCode: 409 });
    const remote = connectors.catalog().find(entry => entry.id === 'scan');
    expect(remote?.login).toEqual({});
    expect(connectors.catalog().find(entry => entry.id === 'local')?.login).toBeUndefined();
    const local = connectors.catalog(true).find(entry => entry.id === 'scan');
    expect(local?.login?.stateDir).toBe(stateDir());
    const program = loginPlugin.manifest.process.login?.args[0];
    expect(local?.login?.terminal).toBe(`DAYUAN_STATE_DIR=${stateDir()} ${process.execPath} ${program} login`);
  });
});
