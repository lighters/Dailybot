import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { ModelService } from '../src/models/service.js';
import { UNSUITABLE_MODEL_PATTERNS } from '../src/models/routing/policy.js';
import { RequestBudget } from '../src/runtime/budget.js';
import { ProductStore } from '../src/storage/product-store.js';

// Offline evidence against the real Pi 1.1.0 builtin catalog; no request leaves the process.
const OAUTH_EXPIRES_MS = 60 * 60_000;
const FAKE_OPENAI_OAUTH = { type: 'oauth', refresh: 'fake-refresh', access: 'fake-access' };
const FAKE_ANTHROPIC_KEY = { type: 'api_key', key: 'sk-ant-fake-test-key' };
const FAKE_MINIMAX_KEY = { type: 'api_key', key: 'minimax-fake-test-key' };

let dir: string;
let store: ProductStore;
let service: ModelService;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-catalog-'));
});

afterEach(async () => {
  await service?.close();
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

async function connect(credentials: Record<string, unknown>) {
  await writeFile(join(dir, 'credentials.json'), JSON.stringify(credentials), { mode: 0o600 });
  store = new ProductStore(join(dir, 'product.sqlite'));
  service = new ModelService(dir, store, new RequestBudget(store));
  await service.router.refresh();
}

function task(origin: TaskRecord['origin']): TaskRecord {
  return {
    taskId: 't1',
    runId: 'r1',
    botId: 'b1',
    revision: 1,
    prompt: '你好',
    botSnapshot: { isMain: false } as TaskRecord['botSnapshot'],
    history: [],
    status: 'queued',
    phase: 'queued',
    maxRequests: 6,
    delayMs: 0,
    createdAt: '2026-10-16T12:00:00.000Z',
    updatedAt: '2026-10-16T12:00:00.000Z',
    origin,
  } as TaskRecord;
}

async function routes() {
  const available = new Set((await service.models.getAvailable()).map(model => `${model.provider}/${model.id}`));
  const result: Record<string, string[]> = {};
  for (const [tier, origin] of [['strong', 'delegation'], ['fast', 'chat'], ['economy', 'summary']] as const) {
    const route = service.router.route(task(origin));
    expect(route?.tier).toBe(tier);
    const ids = route?.candidates.map(candidate => `${candidate.providerId}/${candidate.modelId}`) ?? [];
    for (const id of ids) {
      expect(available.has(id)).toBe(true);
      expect(UNSUITABLE_MODEL_PATTERNS.some(pattern => pattern.test(id))).toBe(false);
    }
    result[tier] = ids;
  }
  return result;
}

test('an OpenAI subscription alone routes to vetted chat models from the real catalog', async () => {
  await connect({ openai: { ...FAKE_OPENAI_OAUTH, expires: Date.now() + OAUTH_EXPIRES_MS } });
  expect(await routes()).toEqual({
    strong: ['openai/gpt-daybreak-red-latest', 'openai/gpt-6-astra', 'openai/gpt-5.5'],
    fast: ['openai/o4-mini', 'openai/o3-mini', 'openai/gpt-5.4-mini'],
    economy: ['openai/gpt-4.1-nano', 'openai/gpt-5-nano', 'openai/gpt-6-luna'],
  });
});

test('an Anthropic key alone routes to one alias per model from the real catalog', async () => {
  await connect({ anthropic: FAKE_ANTHROPIC_KEY });
  expect(await routes()).toEqual({
    strong: ['anthropic/claude-fable-5-1', 'anthropic/claude-opus-5-5', 'anthropic/claude-fable-5'],
    fast: ['anthropic/claude-haiku-4-5', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-sonnet-5'],
    economy: ['anthropic/claude-haiku-5-5', 'anthropic/claude-haiku-4-5', 'anthropic/claude-sonnet-5-5'],
  });
});

test('a MiniMax China key alone routes strong to MiniMax-M3 from the real catalog', async () => {
  // Pi 1.1.0 lists MiniMax-M2.7, MiniMax-M2.7-highspeed and MiniMax-M3 only; there is no M3 speed variant.
  await connect({ 'minimax-cn': FAKE_MINIMAX_KEY });
  expect(await routes()).toEqual({
    strong: ['minimax-cn/MiniMax-M3', 'minimax-cn/MiniMax-M2.7-highspeed', 'minimax-cn/MiniMax-M2.7'],
    fast: ['minimax-cn/MiniMax-M2.7-highspeed', 'minimax-cn/MiniMax-M3', 'minimax-cn/MiniMax-M2.7'],
    economy: ['minimax-cn/MiniMax-M3', 'minimax-cn/MiniMax-M2.7', 'minimax-cn/MiniMax-M2.7-highspeed'],
  });
});
