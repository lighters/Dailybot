import { afterEach, expect, test } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';

const TEST_DEADLINE_MS = 12_000;
const OWN_PROCESS_WAIT_MS = 1000;
const fixtures: string[] = [];
const runners: ChildProcess[] = [];
const servers: Server[] = [];
const root = resolve('.');

const hostSource = `
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
writeFileSync('host-pid', String(process.pid));
if (process.env.FIXTURE_HOST_EXIT) process.exit(42);
const directory = process.env.DAILYBOT_DATA_DIR;
const instance = createHash('sha256').update(realpathSync(directory)).digest('hex').slice(0, 16);
const server = createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(request.url === '/api/health'
    ? { instance: process.env.FIXTURE_WRONG_HOST ? 'different-directory' : instance }
    : request.url === '/api/status' ? { environment: basename(directory) } : { bots: [] }));
});
server.listen(Number(process.env.DAILYBOT_PORT), '127.0.0.1');
writeFileSync('host-env.json', JSON.stringify({
  bind: process.env.DAILYBOT_BIND_HOST, search: process.env.DAILYBOT_SEARCH_PROVIDER,
  free: process.env.DAILYBOT_FREE_GATEWAY_URL, enterprise: process.env.DAILYBOT_ENTERPRISE_GATEWAY_URL,
  fixed: process.env.DAILYBOT_E2E_ENTERPRISE_FIXED,
}));
process.on('SIGTERM', () => {
  writeFileSync('host-term-seen', 'owned host received TERM');
  if (!process.env.FIXTURE_IGNORE_TERM) server.close(() => process.exit(0));
});
`;

function fixture(scene = ''): string {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-runner-test-'));
  fixtures.push(dir);
  for (const directory of ['scripts/e2e', 'src/app', 'web/src', 'dist/server/app']) {
    mkdirSync(join(dir, directory), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
  symlinkSync(join(root, '.git'), join(dir, '.git'), 'dir');
  for (const file of ['scripts/e2e/run.mts', 'src/app/health.ts', 'src/app/build-info.ts']) {
    writeFileSync(join(dir, file), readFileSync(join(root, file)));
  }
  writeFileSync(join(dir, 'dist/build-info.json'), JSON.stringify({ commit: 'HEAD', builtAt: '2099-01-01T00:00:00Z' }));
  writeFileSync(join(dir, 'dist/server/app/server.js'), hostSource);
  writeFileSync(join(dir, 'scripts/e2e/seed.mts'), "console.log('{}');");
  writeFileSync(join(dir, 'scripts/e2e/e2e-ia.mjs'), 'process.exit(Number(process.env.FIXTURE_IA_EXIT ?? 0));');
  const body = `import { writeFileSync } from 'node:fs';
writeFileSync('scene-pid', String(process.pid));
writeFileSync('scene-ran', process.env.DAILYBOT_E2E_BASE);
console.log('synthetic-scene-stdout');
console.error('synthetic-scene-stderr');
${scene}
`;
  for (const name of ['e2e-workspace-controls.mjs', 'e2e-group-attach.mjs']) {
    writeFileSync(join(dir, 'scripts/e2e', name), body);
  }
  return dir;
}

async function listen(server = createServer()): Promise<number> {
  servers.push(server);
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  return (server.address() as AddressInfo).port;
}

async function unusedPort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>((accept, reject) => server.close(error => error ? reject(error) : accept()));
  servers.splice(servers.indexOf(server), 1);
  return port;
}

function launch(dir: string, port: number, environment: NodeJS.ProcessEnv = {}, script = 'e2e-workspace-controls.mjs') {
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/e2e/run.mts', script, '--keep'], {
    cwd: dir, detached: process.platform !== 'win32',
    env: { ...process.env, DAILYBOT_E2E_PORT: String(port), DAILYBOT_E2E_TIMEOUT_MS: '1000', ...environment },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  runners.push(child);
  let output = '';
  child.stdout.on('data', data => { output += String(data); });
  child.stderr.on('data', data => { output += String(data); });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }>((accept, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      for (const match of output.matchAll(/ · (.+)/gu)) fixtures.push(match[1]);
      accept({ code, signal, output });
    });
  });
  return { child, done };
}

async function waitForFile(path: string) {
  const deadline = Date.now() + TEST_DEADLINE_MS;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`Fixture did not create ${path}`);
    await new Promise(accept => setTimeout(accept, 20));
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

afterEach(async () => {
  for (const child of runners.splice(0)) {
    if (child.pid) {
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
    }
  }
  for (const dir of fixtures) for (const file of ['host-pid', 'scene-pid', 'grandchild-pid']) {
    if (!existsSync(join(dir, file))) continue;
    const pid = Number(readFileSync(join(dir, file), 'utf8'));
    try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL'); } catch { /* Old runner used no child group. */ }
    try { process.kill(pid, 'SIGKILL'); } catch { /* Already exited. */ }
  }
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(accept => server.close(() => accept()));
  }
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('an occupied loopback port cannot receive any runner GET or sentinel write', async () => {
  const requests: string[] = [];
  const foreign = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.setHeader('content-type', 'application/json');
    response.end('{"bots":[]}');
  });
  const port = await listen(foreign);
  const dir = fixture("await fetch(process.env.DAILYBOT_E2E_BASE + '/sentinel', { method: 'POST' });");
  const result = await launch(dir, port).done;
  expect(result.code).toBe(1);
  expect(existsSync(join(dir, 'scene-ran'))).toBe(false);
  expect(requests).toEqual([]);
});

test('a host with the wrong data-directory identity cannot run the scene', async () => {
  const dir = fixture();
  const result = await launch(dir, await unusedPort(), { FIXTURE_WRONG_HOST: '1' }).done;
  expect(result.code).toBe(1);
  expect(existsSync(join(dir, 'scene-ran'))).toBe(false);
});

test('a newly started owned host runs a normal recipe with isolated environment and disk logs', async () => {
  const dir = fixture();
  const result = await launch(dir, await unusedPort(), {
    DAILYBOT_BIND_HOST: '0.0.0.0', DAILYBOT_FREE_GATEWAY_URL: 'https://external.invalid',
    DAILYBOT_ENTERPRISE_GATEWAY_URL: 'https://enterprise.invalid', DAILYBOT_E2E_ENTERPRISE_FIXED: '1',
    DAILYBOT_SEARCH_PROVIDER: 'unexpected-provider',
  }).done;
  expect(result.code).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, 'host-env.json'), 'utf8'))).toEqual({ bind: '127.0.0.1', search: 'faux' });
  const directory = result.output.match(/ · (.+)/u)?.[1];
  expect(directory).toBeTruthy();
  if (directory) {
    fixtures.push(directory);
    expect(readFileSync(join(directory, 'e2e-workspace-controls.mjs.log'), 'utf8'))
      .toBe('synthetic-scene-stdout\nsynthetic-scene-stderr\n');
  }
});

test('a failed scene keeps its exact reported exit code and the wrapper fails', async () => {
  const dir = fixture('process.exit(7);');
  const result = await launch(dir, await unusedPort()).done;
  expect(result.code).toBe(1);
  expect(result.output).toContain('退出码 7');
});

test('an IA prerequisite failure prevents the main group scene', async () => {
  const dir = fixture();
  const result = await launch(dir, await unusedPort(), { FIXTURE_IA_EXIT: '9' }, 'e2e-group-attach.mjs').done;
  expect(result.code).toBe(1);
  expect(result.output).toContain('退出码 9');
  expect(existsSync(join(dir, 'scene-ran'))).toBe(false);
});

test('a failed host exits promptly instead of spending the readiness deadline polling another host', async () => {
  const dir = fixture();
  const started = Date.now();
  const result = await launch(dir, await unusedPort(), { FIXTURE_HOST_EXIT: '1' }).done;
  expect(result.code).toBe(1);
  expect(Date.now() - started).toBeLessThan(3000);
  expect(existsSync(join(dir, 'scene-ran'))).toBe(false);
});

test('a hanging scene times out and leaves no owned host or scene alive', async () => {
  const dir = fixture('setInterval(() => {}, 1000);');
  const result = await launch(dir, await unusedPort()).done;
  expect(result.code).toBe(1);
  expect(result.output).toContain('退出码 124');
  for (const file of ['host-pid', 'scene-pid']) expect(alive(Number(readFileSync(join(dir, file), 'utf8')))).toBe(false);
});

test.each(['SIGINT', 'SIGTERM'] as const)('%s cleans only owned children and preserves interrupted evidence', async signal => {
  const dir = fixture('setInterval(() => {}, 1000);');
  const foreign = createServer((_, response) => response.end('foreign untouched'));
  const foreignPort = await listen(foreign);
  const run = launch(dir, await unusedPort());
  await waitForFile(join(dir, 'scene-ran'));
  run.child.kill(signal);
  const result = await run.done;
  expect(result.code).toBe(signal === 'SIGINT' ? 130 : 143);
  await new Promise(accept => setTimeout(accept, OWN_PROCESS_WAIT_MS));
  for (const file of ['host-pid', 'scene-pid']) expect(alive(Number(readFileSync(join(dir, file), 'utf8')))).toBe(false);
  expect(await (await fetch(`http://127.0.0.1:${foreignPort}`)).text()).toBe('foreign untouched');
  const directory = result.output.match(/ · (.+)/u)?.[1];
  expect(directory && existsSync(directory)).toBeTruthy();
  if (directory) fixtures.push(directory);
});

test.each([
  ['SIGINT', 'SIGINT'], ['SIGTERM', 'SIGTERM'], ['SIGINT', 'SIGTERM'], ['SIGTERM', 'SIGINT'],
] as const)('%s followed by %s cannot interrupt owned-child cleanup', async (first, repeated) => {
  const dir = fixture(`
process.on('SIGTERM', () => {});
writeFileSync('signals-ready', 'ready');
setInterval(() => {}, 1000);
`);
  const foreign = createServer((_, response) => response.end('foreign untouched'));
  const foreignPort = await listen(foreign);
  const run = launch(dir, await unusedPort(), { FIXTURE_IGNORE_TERM: '1' });
  await waitForFile(join(dir, 'signals-ready'));
  run.child.kill(first);
  await waitForFile(join(dir, 'host-term-seen'));
  run.child.kill(repeated);
  const result = await run.done;
  expect(result.code).toBe(first === 'SIGINT' ? 130 : 143);
  expect(result.signal).toBeNull();
  for (const file of ['host-pid', 'scene-pid']) expect(alive(Number(readFileSync(join(dir, file), 'utf8')))).toBe(false);
  expect(await (await fetch(`http://127.0.0.1:${foreignPort}`)).text()).toBe('foreign untouched');
  const directory = result.output.match(/ · (.+)/u)?.[1];
  expect(directory && existsSync(directory)).toBeTruthy();
});

test('seed stderr cannot replace the seed JSON passed to the normal group scene', async () => {
  const dir = fixture("if (JSON.parse(process.argv[2]).synthetic !== true) process.exit(8);");
  writeFileSync(join(dir, 'scripts/e2e/seed.mts'), "console.log('{\"synthetic\":true}'); console.error('synthetic warning');");
  const result = await launch(dir, await unusedPort(), {}, 'e2e-group-attach.mjs').done;
  expect(result.code).toBe(0);
  const directory = result.output.match(/ · (.+)/u)?.[1];
  expect(directory).toBeTruthy();
  if (directory) {
    expect(readFileSync(join(directory, 'seed.mts.stdout.log'), 'utf8')).toBe('{"synthetic":true}\n');
    const stderr = readFileSync(join(directory, 'seed.mts.stderr.log'), 'utf8');
    expect(stderr).toContain('synthetic warning\n');
    expect(stderr).not.toContain('{"synthetic":true}');
  }
});

test('an owned host ignoring TERM is killed within the bounded stop deadline', async () => {
  const dir = fixture();
  const started = Date.now();
  const result = await launch(dir, await unusedPort(), { FIXTURE_IGNORE_TERM: '1' }).done;
  expect(result.code).toBe(0);
  expect(Date.now() - started).toBeLessThan(9000);
  expect(alive(Number(readFileSync(join(dir, 'host-pid'), 'utf8')))).toBe(false);
});

test('owned POSIX descendants are stopped even after their scenario parent exits', async () => {
  const scene = process.platform === 'win32' ? '' : `
const { spawn } = await import('node:child_process');
const code = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.send('ready');";
const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
writeFileSync('grandchild-pid', String(child.pid));
await new Promise(accept => child.once('message', accept));
process.exit(0);
`;
  const dir = fixture(scene);
  const result = await launch(dir, await unusedPort()).done;
  expect(result.code).toBe(0);
  if (process.platform !== 'win32') expect(alive(Number(readFileSync(join(dir, 'grandchild-pid'), 'utf8')))).toBe(false);
});

test('large scene output is preserved on disk without becoming wrapper captured output', async () => {
  const bytes = 2 * 1024 * 1024;
  const dir = fixture(`await new Promise(accept => process.stdout.write('x'.repeat(${bytes}), accept));`);
  const result = await launch(dir, await unusedPort()).done;
  expect(result.code).toBe(0);
  const directory = result.output.match(/ · (.+)/u)?.[1];
  expect(directory).toBeTruthy();
  expect(result.output.length).toBeLessThan(2000);
  if (directory) expect(statSync(join(directory, 'e2e-workspace-controls.mjs.log')).size).toBeGreaterThan(bytes);
});
