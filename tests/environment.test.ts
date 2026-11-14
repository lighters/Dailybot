import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
afterEach(async () => {
  await server?.close();
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

test('the device tab names the environment after its data directory', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-personal-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app);
  const bot = app.bots.list().find(b => b.isMain);
  if (!bot) throw new Error('main assistant missing');
  const details = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` });
  expect(details.json().computer.environment).toBe(basename(dir));
  const status = await server.inject({ method: 'GET', url: '/api/status' });
  expect(status.json().environment).toBe(basename(dir));
});
