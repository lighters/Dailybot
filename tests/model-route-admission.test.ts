import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { BotService } from '../src/bots/service.js';
import { isLiveTask, type BotDefinition, type TaskRecord } from '../src/contracts/domain.js';
import { ROUTING_POLICY_VERSION, classifyTask, type ModelRoute } from '../src/models/routing/policy.js';
import { ProductStore } from '../src/storage/product-store.js';
import { HandoffService } from '../src/tasks/handoff.js';
import { TaskService } from '../src/tasks/service.js';

const ROUTED_AT = '2026-10-16T12:00:00.000Z';
const LEGACY_MODEL = { mode: 'chatgpt', providerId: 'openai', modelId: 'legacy-model' } as const;
const SIMULATION = { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' } as const;
const WAIT_MS = 5000;

let dir: string;
let store: ProductStore;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-route-admission-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function routeFor(task: TaskRecord): ModelRoute {
  return {
    tier: classifyTask(task),
    candidates: [{ providerId: 'fake-a', modelId: 'm1', subscription: false, crossTier: false }],
    policyVersion: ROUTING_POLICY_VERSION,
    routedAt: ROUTED_AT,
  };
}

function services(routeModel: (task: TaskRecord) => ModelRoute | undefined) {
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 9, 17, () => SIMULATION, undefined, routeModel);
  const handoffs = new HandoffService(store, tasks, bots, undefined, routeModel);
  const main = bots.list().find((bot) => bot.isMain) as BotDefinition;
  const researcher = bots.create({ name: '小研', purpose: '研究本次资料' }, 'researcher').bot;
  const delegationContext = [researcher].map(({ botId, name, purpose, profileVersion }) => ({ botId, name, purpose, profileVersion }));
  return { tasks, handoffs, main, researcher, delegationContext };
}

test('without connected providers tasks keep the faux path unchanged', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const main = app.bots.list().find((bot) => bot.isMain) as BotDefinition;
  const task = app.tasks.send(main.botId, '你好', 'plain-1');
  expect(task.modelRoute).toBeUndefined();
  expect(task.model).toEqual(SIMULATION);
  expect(app.router.connected()).toBe(false);
  await app.waitForTask(task.taskId, WAIT_MS);
  const reply = app.tasks.chat(main.botId).at(-1);
  expect(reply?.content).toContain('模拟模式');
});

test('chat, summary, reply and delegation tasks get their own tiers', () => {
  const { tasks, handoffs, main, researcher, delegationContext } = services(routeFor);
  const chat = tasks.send(main.botId, '你好', 'chat-1');
  expect(chat.modelRoute?.tier).toBe('fast');
  expect(chat.modelRoute?.routedAt).toBe(ROUTED_AT);
  expect(chat.model).toBeUndefined();
  const summary = tasks.send(main.botId, '请摘要', 'summary-1', { origin: 'summary' });
  expect(summary.modelRoute?.tier).toBe('economy');
  const source = tasks.patch(chat.taskId, {
    routineResult: { action: 'create', routineId: 'r1', summary: '已创建' },
    status: 'failed',
  });
  const reply = tasks.retryReply(source.taskId, 'reply-1');
  expect(reply.modelRoute?.tier).toBe('economy');
  expect(reply.model).toBeUndefined();
  const parent = tasks.send(main.botId, '让小研整理这次资料', 'parent-1');
  tasks.patch(parent.taskId, { delegationContext });
  const child = handoffs.admit(parent.taskId, { botId: researcher.botId, objective: '整理这次资料' });
  expect(child.modelRoute?.tier).toBe('strong');
  expect(isLiveTask(child)).toBe(true);
});

test('delegated child is routed for itself instead of copying the parent', () => {
  const legacy = services(() => undefined);
  const legacyParent = legacy.tasks.send(legacy.main.botId, '让小研整理这次资料', 'parent-legacy');
  legacy.tasks.patch(legacyParent.taskId, { delegationContext: legacy.delegationContext, model: LEGACY_MODEL });
  const copied = legacy.handoffs.admit(legacyParent.taskId, { botId: legacy.researcher.botId, objective: '整理这次资料' });
  expect(copied.model).toEqual(LEGACY_MODEL);
  expect(copied.modelRoute).toBeUndefined();

  const routed = services(routeFor);
  const parent = routed.tasks.send(routed.main.botId, '让小研整理这次资料', 'parent-routed');
  routed.tasks.patch(parent.taskId, { delegationContext: routed.delegationContext, model: LEGACY_MODEL });
  const child = routed.handoffs.admit(parent.taskId, { botId: routed.researcher.botId, objective: '整理这次资料' });
  expect(child.modelRoute?.tier).toBe('strong');
  expect(child.model).toBeUndefined();
});

test('a live parent cannot silently delegate to Faux after its routable provider disappears', () => {
  let connected = true;
  const { tasks, handoffs, main, researcher, delegationContext } = services(task => connected ? routeFor(task) : undefined);
  const parent = tasks.send(main.botId, '让小研整理这次资料', 'parent-disconnected');
  tasks.patch(parent.taskId, { delegationContext });
  connected = false;
  expect(() => handoffs.admit(parent.taskId, { botId: researcher.botId, objective: '整理这次资料' }))
    .toThrow('当前没有可用的模型路由');
  expect(tasks.children(parent.taskId)).toEqual([]);
  expect(tasks.chat(researcher.botId)).toEqual([]);
});

test('legacy task with model field still runs on its recorded provider', () => {
  const { tasks, main } = services(() => undefined);
  const task = tasks.send(main.botId, '你好', 'legacy-1');
  expect(task.model).toEqual(SIMULATION);
  expect(isLiveTask(task)).toBe(false);
  expect(isLiveTask({ ...task, model: LEGACY_MODEL })).toBe(true);
  expect(isLiveTask({ ...task, model: undefined, modelRoute: routeFor(task) })).toBe(true);
  expect(isLiveTask({ ...task, model: undefined, modelRoute: { ...routeFor(task), candidates: [] } })).toBe(false);
});
