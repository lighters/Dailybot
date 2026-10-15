import { expect, test } from 'vitest';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileCredentials } from '../src/models/credentials.js';
import { openApplication } from '../src/app/bootstrap.js';
import { ProductStore } from '../src/storage/product-store.js';
import { RequestBudget } from '../src/runtime/budget.js';
import { updateBudgetSettings } from '../src/models/budget-settings.js';
test('application-owned credentials serialize writes, persist securely and expose only metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-auth-'));
  try {
    const file = join(dir, 'credentials.json'); const store = new FileCredentials(file);
    await Promise.all(['a', 'b'].map(provider => store.modify(provider, async () => ({ type: 'api_key', key: 'fixture-key' }))));
    const reopened = new FileCredentials(file);
    expect(await reopened.list()).toEqual([{ providerId: 'a', type: 'api_key' }, { providerId: 'b', type: 'api_key' }]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(await reopened.list())).not.toContain('fixture-key');
    await reopened.delete('a'); expect(await reopened.read('a')).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('configured daily real-call quota is non-refundable and survives reopening', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-quota-')); const file = join(dir, 'product.sqlite');
  let store = new ProductStore(file);
  try {
    updateBudgetSettings(store, { dailyLiveRequests: 3, perTaskRequests: 12 });
    for (let i = 0; i < 3; i++) {
      store.put('task', `run-${i}`, { status: 'running', maxRequests: 12 });
      new RequestBudget(store).reserve(`run-${i}`, 'openai');
    }
    store.close(); store = new ProductStore(file);
    store.put('task', 'another-run', { status: 'running', maxRequests: 12 });
    expect(() => new RequestBudget(store).reserve('another-run', 'openai')).toThrow('今日 3 次');
    expect(store.liveCalls()).toBe(3);
    new RequestBudget(store).reserve('another-run', 'faux');
    expect(store.liveCalls()).toBe(3);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});
test('live mode cannot activate without its own authorization and defaults remain simulation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-model-')); const app = await openApplication({ dataDir: dir, delayMs: 5 });
  try {
    const status = await app.models.status();
    expect(status.mode).toBe('simulation'); expect(status.liveLimit).toBe(100);
    await expect(app.models.activate('gpt-6-astra')).rejects.toThrow('授权');
    expect(app.metrics().modelRequests).toBe(0);
    expect(JSON.stringify(status)).not.toMatch(/refresh|access_token/);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});
