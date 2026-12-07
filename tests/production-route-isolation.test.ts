import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openApplication } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';

test('the production server keeps both recovery fixture endpoints private to the test host', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-product-routes-'));
  const app = await openApplication({ dataDir });
  try {
    const server = await createHttpServer(app, { dataDir });
    try {
      await server.ready();
      expect(server.hasRoute({ method: 'GET', url: '/api/health' })).toBe(true);
      expect(server.hasRoute({ method: 'GET', url: '/__e2e/recovery-state' })).toBe(false);
      expect(server.hasRoute({ method: 'POST', url: '/__e2e/recovery-control' })).toBe(false);
    } finally {
      await server.close();
    }
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
