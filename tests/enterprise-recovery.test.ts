import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { GatewayStore } from '../src/gateway/store.js';
import { createGatewayServer } from '../src/gateway/server.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

let dir: string;
let gateway: FastifyInstance | undefined;
let store: GatewayStore | undefined;
const children: ChildProcess[] = [];
const worker = fileURLToPath(new URL('../scripts/enterprise-recovery-worker.ts', import.meta.url));
afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>(done => child.once('exit', () => done()));
      child.kill('SIGKILL');
      await exited;
    }
  }
  children.length = 0;
  await gateway?.close();
  store?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function run(mode: string, url: string, code: string) {
  const child = fork(worker, [mode, join(dir, 'product'), url, code], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  children.push(child);
  const ready = new Promise<{ enterprise: { status: string }; routing: Record<string, { providerId: string }> }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Enterprise recovery worker timed out')), WORKER_MESSAGE_TIMEOUT_MS);
    child.once('message', value => { clearTimeout(timer); resolve(JSON.parse(JSON.stringify(value))); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Enterprise worker exited: ${code}`)); });
  });
  return { child, ready };
}
async function kill(child: ChildProcess) {
  const exited = new Promise<void>(done => child.once('exit', () => done()));
  child.kill('SIGKILL');
  await exited;
}

test('SIGKILL preserves enterprise activation and cannot resurrect a subsequently disabled authorization', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-enterprise-recovery-'));
  store = new GatewayStore(join(dir, 'gateway.sqlite'));
  const { code } = store.issueEnterpriseCode('synthetic-recovery');
  gateway = createGatewayServer({
    store, upstreamUrl: 'https://upstream.invalid/v1', upstreamKey: 'synthetic-key', openAIModel: 'gpt-6.1-terra',
    fetch: async () => { throw new Error('Recovery must not make model calls'); },
  });
  await gateway.listen({ host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
  const activate = run('activate', url, code);
  expect((await activate.ready).enterprise.status).toBe('connected');
  await kill(activate.child);
  const disable = run('disable', url, code);
  expect((await disable.ready).enterprise.status).toBe('disconnected');
  await kill(disable.child);
  const read = run('read', url, code);
  const recovered = await read.ready;
  expect(recovered.enterprise.status).toBe('disconnected');
  expect(Object.values(recovered.routing).some(candidate => candidate.providerId === 'dailybot-enterprise')).toBe(false);
});
