import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { CommandRun } from '../src/computer/commands.js';

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
const lanHost = '192.168.1.8:4317';
const lanOrigin = `http://${lanHost}`;
const phone = '192.168.1.20';

afterEach(async () => {
  await server?.close();
  await app?.close();
  server = undefined;
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function setup(lan = false) {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'dailybot-computer-http-')));
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testSimulation: true,
    computerShell: '/bin/sh',
    computerHome: dir,
  });
  server = await createHttpServer(
    app,
    lan ? { dataDir: join(dir, 'app'), bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'] } : undefined
  );
  return { app, server };
}

async function pairPhone(): Promise<string> {
  const { secret } = JSON.parse(await readFile(join(dir, 'app', 'device-pairing.json'), 'utf8')) as { secret: string };
  const reply = await server!.inject({
    method: 'POST',
    url: '/api/devices/pair',
    headers: { host: lanHost, origin: lanOrigin },
    remoteAddress: phone,
    payload: { secret },
  });
  return String(reply.headers['set-cookie']).split(';')[0];
}

async function pendingCommand(application: Application): Promise<{ row: CommandRun; done: Promise<unknown> }> {
  const main = application.bots.list().find(bot => bot.isMain)!;
  const task = application.tasks.send(main.botId, '准备命令', `cmd-${Math.random()}`);
  await application.waitForTask(task.taskId);
  const done = application.computer.run({ command: 'echo hi', reason: '测试' }, task.runId, 'call-1');
  await expect.poll(() => application.computer.commands.listForTask(task.taskId)[0]?.status).toBe('pending_approval');
  return { row: application.computer.commands.listForTask(task.taskId)[0], done };
}

test('GET /api/computer reports defaults and local true on loopback', async () => {
  const { server } = await setup();
  const body = (await server.inject({ url: '/api/computer' })).json();
  expect(body).toMatchObject({ execution: 'ask', commandTimeoutMinutes: 5, local: true, pending: 0, recent: [] });
  expect(typeof body.hostname).toBe('string');
});

test('PUT /api/computer/settings changes the mode on this Mac', async () => {
  const { server } = await setup();
  const reply = await server.inject({ method: 'PUT', url: '/api/computer/settings', payload: { execution: 'always' } });
  expect(reply.statusCode).toBe(200);
  expect((await server.inject({ url: '/api/computer' })).json().execution).toBe('always');
  const bad = await server.inject({ method: 'PUT', url: '/api/computer/settings', payload: { execution: 'x' } });
  expect(bad.statusCode).toBe(400);
});

test('PUT /api/computer/settings saves the unattended confirmation limit and rejects one out of range', async () => {
  const { server } = await setup();
  expect((await server.inject({ url: '/api/computer' })).json().unattendedApprovalMinutes).toBe(1_440);
  const url = '/api/computer/settings';
  const saved = await server.inject({ method: 'PUT', url, payload: { unattendedApprovalMinutes: 120 } });
  expect(saved.statusCode).toBe(200);
  expect((await server.inject({ url: '/api/computer' })).json().unattendedApprovalMinutes).toBe(120);
  const bad = await server.inject({ method: 'PUT', url, payload: { unattendedApprovalMinutes: 10_081 } });
  expect(bad.statusCode).toBe(400);
  expect(bad.json().error).toBe('无人在场时的确认时限应在 10 分钟到 7 天之间');
  expect((await server.inject({ url: '/api/computer' })).json().unattendedApprovalMinutes).toBe(120);
});

test('a decision on this Mac runs the command and a second decision returns 409', async () => {
  const { app, server } = await setup();
  const { row, done } = await pendingCommand(app);
  const url = `/api/computer/commands/${row.id}/decision`;
  expect((await server.inject({ method: 'POST', url, payload: { decision: 'allow_once' } })).statusCode).toBe(200);
  expect(await done).toMatchObject({ status: 'succeeded', output: 'hi\n' });
  const again = await server.inject({ method: 'POST', url, payload: { decision: 'deny' } });
  expect(again.statusCode).toBe(409);
  expect(again.json().error).toBe('这条命令已处理');
  expect((await server.inject({ url: `/api/computer/commands/${row.id}` })).json().status).toBe('succeeded');
});

test('a paired phone can read but not change settings, decide or stop', async () => {
  const { app, server } = await setup(true);
  const cookie = await pairPhone();
  const { row } = await pendingCommand(app);
  const headers = { host: lanHost, origin: lanOrigin, cookie };
  const read = await server.inject({ url: '/api/computer', headers, remoteAddress: phone });
  expect(read.statusCode).toBe(200);
  expect(read.json()).toMatchObject({ local: false, pending: 1 });
  const attempts = [
    { method: 'PUT' as const, url: '/api/computer/settings', payload: { execution: 'always' } },
    { method: 'POST' as const, url: `/api/computer/commands/${row.id}/decision`, payload: { decision: 'allow_once' } },
    { method: 'POST' as const, url: `/api/computer/commands/${row.id}/stop`, payload: {} },
  ];
  for (const attempt of attempts) {
    const reply = await server.inject({ ...attempt, headers, remoteAddress: phone });
    expect(reply.statusCode).toBe(403);
    expect(reply.json().error).toBe('请在这台电脑上操作');
  }
  expect(app.computer.commands.get(row.id)?.status).toBe('pending_approval');
  app.computer.decide(row.id, 'deny');
});

test('a LAN peer spoofing a loopback Host header cannot decide', async () => {
  const { app, server } = await setup(true);
  const cookie = await pairPhone();
  const { row } = await pendingCommand(app);
  const reply = await server.inject({
    method: 'POST',
    url: `/api/computer/commands/${row.id}/decision`,
    headers: { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317', cookie },
    remoteAddress: phone,
    payload: { decision: 'allow_once' },
  });
  expect(reply.statusCode).toBeGreaterThanOrEqual(400);
  expect(app.computer.commands.get(row.id)?.status).toBe('pending_approval');
  app.computer.decide(row.id, 'deny');
});

test('a cross-origin decision is rejected', async () => {
  const { app, server } = await setup();
  const { row } = await pendingCommand(app);
  const reply = await server.inject({
    method: 'POST',
    url: `/api/computer/commands/${row.id}/decision`,
    headers: { origin: 'https://evil.example' },
    payload: { decision: 'allow_once' },
  });
  expect(reply.statusCode).toBe(403);
  expect(app.computer.commands.get(row.id)?.status).toBe('pending_approval');
  app.computer.decide(row.id, 'deny');
});

test('chat includes the commands of its tasks', async () => {
  const { app, server } = await setup();
  const { row } = await pendingCommand(app);
  const main = app.bots.list().find(bot => bot.isMain)!;
  const chat = (await server.inject({ url: `/api/bots/${main.botId}/chat` })).json();
  expect(chat.commands).toEqual([expect.objectContaining({ id: row.id, status: 'pending_approval' })]);
  app.computer.decide(row.id, 'deny');
});
