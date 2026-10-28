import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { reachesNetwork } from '../src/computer/risk.js';
import { LocalExecutor } from '../src/computer/executor.js';

const COMMAND_TIMEOUT_MS = 4000;
const paths = { home: '/synthetic', dataDir: '/synthetic/data', updatesDir: '/synthetic/updates', hostPorts: [4317, 4318, 5173] };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test('a loopback curl requires an explicit all-host proxy bypass and cannot override it', () => {
  expect(reachesNetwork('curl -q http://localhost:3000/', paths)).toBe(true);
  expect(reachesNetwork("curl -q --noproxy '*' http://localhost:3000/", paths)).toBe(false);
  for (const command of [
    'curl -q --noproxy * http://localhost:3000/',
    "curl -q '--noproxy' * http://localhost:3000/",
    "curl -q --noproxy '*' --noproxy * http://localhost:3000/",
    "curl -q --noproxy '*' --noproxy '' http://localhost:3000/",
    "curl -q --noproxy '*' --noproxy example.com http://localhost:3000/",
    "curl -q --noproxy '*' -x http://proxy.test:8080 http://localhost:3000/",
    "curl -q --noproxy '*' http://localhost:4317/api/bots",
    "curl -q --noproxy '*' https://external.test/",
  ]) expect(reachesNetwork(command, paths)).toBe(true);
});

for (const source of ['http_proxy', 'ALL_PROXY', 'login-profile'] as const) {
  test(`an allowed loopback curl stays direct with a proxy from ${source}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dailybot-loopback-proxy-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const received: string[] = [];
    const target = createServer((_request, response) => { received.push('target'); response.end('SYNTHETIC_DIRECT'); });
    const proxy = createServer((_request, response) => { received.push('proxy'); response.end('SYNTHETIC_PROXY'); });
    for (const server of [target, proxy]) {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      cleanups.push(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      });
    }
    const targetAddress = target.address();
    const proxyAddress = proxy.address();
    if (!targetAddress || typeof targetAddress === 'string' || !proxyAddress || typeof proxyAddress === 'string') {
      throw new Error('Expected loopback listeners');
    }
    const names = [...new Set([...Object.keys(process.env).filter(name => /proxy/iu.test(name)), 'ZDOTDIR'])];
    const previous = new Map(names.map(name => [name, process.env[name]]));
    cleanups.push(async () => {
      for (const name of Object.keys(process.env)) if (/proxy/iu.test(name)) delete process.env[name];
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    for (const name of Object.keys(process.env)) if (/proxy/iu.test(name)) delete process.env[name];
    process.env.NO_PROXY = '';
    process.env.no_proxy = '';
    process.env.ZDOTDIR = dir;
    const proxyUrl = `http://127.0.0.1:${proxyAddress.port}`;
    if (source === 'login-profile') {
      await writeFile(join(dir, '.zprofile'), `export http_proxy='${proxyUrl}'\nexport NO_PROXY=''\nexport no_proxy=''\n`);
    } else process.env[source] = proxyUrl;
    const loginShell = source === 'login-profile' && process.platform === 'darwin';
    const curl = `/usr/bin/curl -q --noproxy '*' -sS http://localhost:${targetAddress.port}/synthetic`;
    const command = source === 'login-profile' && !loginShell ? `. "${join(dir, '.zprofile')}"; ${curl}` : curl;
    expect(reachesNetwork(command, { ...paths, home: dir })).toBe(false);
    const executor = new LocalExecutor({ shell: loginShell ? '/bin/zsh' : '/bin/sh', loginShell });
    const result = await executor.run({
      command, cwd: dir, timeoutMs: COMMAND_TIMEOUT_MS, signal: new AbortController().signal,
      onStart() {}, onOutput() {},
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe('SYNTHETIC_DIRECT');
    expect(received).toEqual(['target']);
  });
}
