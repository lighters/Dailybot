import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Provider } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { resolveTestSimulation } from '../src/app/port.js';
import { BotService } from '../src/bots/service.js';
import { GROUP_KIND } from '../src/contracts/group-chat.js';
import {
  MODEL_NOT_CONNECTED_CODE,
  MODEL_UNAVAILABLE_CODE,
} from '../src/contracts/model-availability.js';
import { QUESTION_KIND, type UserQuestion } from '../src/contracts/questions.js';
import { ProductStore } from '../src/storage/product-store.js';
import { TaskService } from '../src/tasks/service.js';

const WAIT_MS = 10_000;
const CONTEXT_WINDOW = 128_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-onboarding-admission-'));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function syntheticProvider(id = 'synthetic-live', modelId = 'live-1') {
  const handle = fauxProvider({
    provider: id,
    models: [
      {
        id: modelId,
        reasoning: false,
        contextWindow: CONTEXT_WINDOW,
        cost: { ...ZERO_COST, input: 1, output: 1 },
      },
    ],
  });
  const provider: Provider = {
    ...handle.provider,
    auth: {
      apiKey: {
        name: 'API Key',
        login: async () => ({ type: 'api_key', key: 'synthetic-token' }),
        resolve: async ({ credential }) => (
          credential?.type === 'api_key'
            ? { auth: { apiKey: credential.key }, source: 'stored credential' }
            : undefined
        ),
      },
    },
  };
  return { handle, provider };
}

function emptyCatalogProvider(id = 'empty-provider'): Provider {
  const { provider } = syntheticProvider(id, 'unused');
  return {
    ...provider,
    auth: {
      apiKey: {
        name: 'API Key',
        login: async () => ({ type: 'api_key', key: 'synthetic-token' }),
        resolve: async () => undefined,
      },
    },
  };
}

async function openWithServer(
  options: Partial<Parameters<typeof openApplication>[0]> = {},
  subdir = 'host'
) {
  const dataDir = join(dir, subdir);
  app = await openApplication({ dataDir, delayMs: 1, ...options });
  server = await createHttpServer(app, { dataDir });
  return { app, server, dataDir };
}

function outboxCount(targetApp: Application): number {
  const row = targetApp.store.db.prepare('SELECT COUNT(*) AS count FROM outbox').get() as { count: number };
  return row.count;
}

function requestCount(targetApp: Application): number {
  const row = targetApp.store.db.prepare('SELECT COUNT(*) AS count FROM requests').get() as { count: number };
  return row.count;
}

async function connectSynthetic(targetApp: Application, providerId = 'synthetic-live') {
  await targetApp.models.saveApiKey(providerId, 'synthetic-token');
}

test('server simulation flag requires explicit --dev or --test-simulation', () => {
  expect(resolveTestSimulation([])).toBe(false);
  expect(resolveTestSimulation(['--port=4317'])).toBe(false);
  expect(resolveTestSimulation(['--dev'])).toBe(true);
  expect(resolveTestSimulation(['--test-simulation'])).toBe(true);
});

test('fresh host defaults to unconfigured, exposes status/models snapshots, and allows explicit testSimulation', async () => {
  const { app: defaultApp, server: http } = await openWithServer();
  const statusRes = await http.inject({ method: 'GET', url: '/api/status' });
  expect(statusRes.statusCode).toBe(200);
  expect(statusRes.json()).toMatchObject({
    mode: 'unconfigured',
    provider: 'none',
    modelAvailability: {
      mode: 'unconfigured',
      canRun: false,
    },
  });
  expect(statusRes.json().modelAvailability.reason).toBeTruthy();

  const modelsRes = await http.inject({ method: 'GET', url: '/api/models' });
  expect(modelsRes.statusCode).toBe(200);
  expect(modelsRes.json().availability).toEqual(defaultApp.models.availability());

  // Settings endpoints cannot enable testSimulation.
  await http.inject({
    method: 'POST',
    url: '/api/models/budget',
    payload: { dailyLiveRequests: 100, perTaskRequests: 12, testSimulation: true },
  });
  expect(defaultApp.models.availability().mode).toBe('unconfigured');

  await server?.close();
  server = undefined;
  await app?.close();
  app = undefined;

  const sim = await openWithServer({ testSimulation: true }, 'sim-host');
  expect(sim.app.models.availability()).toEqual({ mode: 'simulation', canRun: true });
  const simStatus = await sim.server.inject({ method: 'GET', url: '/api/status' });
  expect(simStatus.json()).toMatchObject({
    mode: 'simulation',
    provider: 'faux',
    modelAvailability: { mode: 'simulation', canRun: true },
  });
});

test('unconfigured host refuses single chat transactionally and same requestId succeeds once live', async () => {
  const { handle, provider } = syntheticProvider();
  handle.appendResponses([fauxAssistantMessage(fauxText('连接后完成回复'))]);
  const { app: host, server: http } = await openWithServer({ testProviders: [provider] });
  const main = host.bots.list().find(bot => bot.isMain)!;

  const uploadRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/attachments`,
    payload: { requestId: 'att-upload-1', fileName: 'brief.txt', content: '需求要点' },
  });
  expect(uploadRes.statusCode).toBe(201);
  const attachmentId = (uploadRes.json() as { id: string }).id;

  const requestId = 'single-chat-same-id';
  const requestsBefore = requestCount(host);
  const refused = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '整理附件', requestId, attachmentIds: [attachmentId] },
  });
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toMatchObject({
    code: MODEL_NOT_CONNECTED_CODE,
  });
  expect(refused.json().error).toBeTruthy();

  // Zero side effects: no message, no task, no outbox, no request record, no budget cost, attachment preserved.
  expect(host.tasks.chat(main.botId)).toHaveLength(0);
  expect(host.tasks.list()).toHaveLength(0);
  expect(outboxCount(host)).toBe(0);
  expect(requestCount(host)).toBe(requestsBefore);
  expect(host.metrics().modelRequests).toBe(0);
  expect(host.store.get('bot-attachment', attachmentId)).toBeDefined();

  // Connecting a synthetic live provider allows the exact same requestId to succeed.
  await connectSynthetic(host);
  expect(host.models.availability()).toEqual({ mode: 'live', canRun: true });

  const accepted = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '整理附件', requestId, attachmentIds: [attachmentId] },
  });
  expect(accepted.statusCode).toBe(202);
  const taskId = (accepted.json() as { taskId: string }).taskId;
  await host.waitForTask(taskId, WAIT_MS);
  const completed = host.tasks.get(taskId);
  expect(completed.status).toBe('succeeded');
  expect(completed.response).toContain('连接后完成回复');
  expect(host.store.get('bot-attachment', attachmentId)).toBeUndefined();

  // Historical exact success replay still returns the original task even if later disconnected.
  await host.models.disconnect('synthetic-live');
  expect(host.models.availability().mode).toBe('unconfigured');
  const replay = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '整理附件', requestId, attachmentIds: [attachmentId] },
  });
  expect(replay.statusCode).toBe(202);
  expect((replay.json() as { taskId: string }).taskId).toBe(taskId);
});

test('group chat, retry-reply, retry-simulation, question, delegation proposal, and routine run refuse then succeed', async () => {
  const { handle, provider } = syntheticProvider();
  handle.appendResponses([
    fauxAssistantMessage(fauxText('群聊回复')),
    fauxAssistantMessage(fauxText('重发聊天回复')),
    fauxAssistantMessage(fauxText('模拟转真实回复')),
    fauxAssistantMessage(fauxText('问题回答完成')),
    fauxAssistantMessage(fauxText('委派执行完成')),
    fauxAssistantMessage(fauxText('手动执行计划完成')),
  ]);
  const { app: host, server: http } = await openWithServer({ testProviders: [provider] });
  const main = host.bots.list().find(bot => bot.isMain)!;
  const specialist = host.bots.create({ name: '研究专员', purpose: '负责调研分析' }, 'create-spec-1').bot;
  const group = host.groups.create({
    requestId: 'create-group-1',
    name: '项目群',
    memberBotIds: [specialist.botId],
  });
  const routine = host.workspace.createRoutine(main.botId, {
    name: '每日简报',
    prompt: '汇总今日事项',
    intervalMinutes: 60,
    requestId: 'create-routine-1',
  });

  // Seed historical finished simulation task & failed reply task & pending question & delegation proposal.
  const simTaskId = 'hist-sim-1';
  const now = new Date().toISOString();
  host.store.put('task', simTaskId, {
    taskId: simTaskId,
    runId: simTaskId,
    botId: main.botId,
    revision: 1,
    prompt: '历史模拟问题',
    botSnapshot: main,
    history: [],
    status: 'succeeded',
    phase: '已完成',
    maxRequests: 12,
    delayMs: 1,
    createdAt: now,
    updatedAt: now,
    origin: 'chat',
    response: '历史模拟回答',
    model: { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' },
  });

  const replySourceId = 'hist-reply-src-1';
  host.store.put('task', replySourceId, {
    taskId: replySourceId,
    runId: replySourceId,
    botId: main.botId,
    revision: 1,
    prompt: '保存计划',
    botSnapshot: main,
    history: [],
    status: 'failed',
    phase: '操作已保存 · 聊天回复失败',
    maxRequests: 12,
    delayMs: 1,
    createdAt: now,
    updatedAt: now,
    origin: 'chat',
    replyStatus: 'failed',
    routineResult: { action: 'created', routineId: routine.id, routineName: routine.name, when: '每 60 分钟' },
  });

  const questionId = 'q-1';
  const question: UserQuestion = {
    questionId,
    taskId: simTaskId,
    botId: main.botId,
    title: '确认汇报范围',
    questions: [{ id: 'scope', kind: 'choice', prompt: '确认汇报范围', options: ['本周'] }],
    status: 'pending',
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  host.store.put(QUESTION_KIND, questionId, question);

  const proposalId = 'prop-delegate-1';
  host.store.put('action-proposal', proposalId, {
    proposalId,
    taskId: simTaskId,
    botId: main.botId,
    tool: 'delegate_to_bot',
    args: { botId: specialist.botId, objective: '调研行业动态' },
    summary: '交给研究专员',
    status: 'pending',
    createdAt: now,
  });

  const callsBefore = host.metrics().modelRequests;
  const tasksBefore = host.tasks.list().length;
  const requestsBefore = requestCount(host);

  // All model-dependent admissions reject with 409 MODEL_NOT_CONNECTED and leave zero side effects.
  const groupRefusal = await http.inject({
    method: 'POST',
    url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '请同步进度', requestId: 'grp-req-1', mentions: [] },
  });
  expect(groupRefusal.statusCode).toBe(409);
  expect(groupRefusal.json().code).toBe(MODEL_NOT_CONNECTED_CODE);
  expect(host.store.get<{ revision: number }>(GROUP_KIND, group.groupId)?.revision).toBe(group.revision);

  const retryReplyRefusal = await http.inject({
    method: 'POST',
    url: `/api/tasks/${replySourceId}/retry-reply`,
    payload: { requestId: 'reply-req-1' },
  });
  expect(retryReplyRefusal.statusCode).toBe(409);
  expect(retryReplyRefusal.json().code).toBe(MODEL_NOT_CONNECTED_CODE);
  expect(host.tasks.get(replySourceId).replyStatus).toBe('failed');
  expect(host.tasks.get(replySourceId).replyRetryTaskId).toBeUndefined();

  const retrySimRefusal = await http.inject({
    method: 'POST',
    url: `/api/tasks/${simTaskId}/retry-simulation`,
    payload: { requestId: 'sim-req-1' },
  });
  expect(retrySimRefusal.statusCode).toBe(409);
  expect(retrySimRefusal.json().code).toBe(MODEL_NOT_CONNECTED_CODE);
  expect(host.tasks.get(simTaskId).simulationRetryTaskId).toBeUndefined();

  const answerRefusal = await http.inject({
    method: 'POST',
    url: `/api/questions/${questionId}/answer`,
    payload: { answers: { scope: '本周' }, expectedRevision: 1, requestId: 'q-req-1' },
  });
  expect(answerRefusal.statusCode).toBe(409);
  expect(answerRefusal.json().code).toBe(MODEL_NOT_CONNECTED_CODE);
  expect(host.store.get<UserQuestion>(QUESTION_KIND, questionId)?.status).toBe('pending');

  const proposalRefusal = await http.inject({
    method: 'POST',
    url: `/api/proposals/${proposalId}/confirm`,
    payload: { requestId: 'prop-req-1' },
  });
  expect(proposalRefusal.statusCode).toBe(409);
  expect(proposalRefusal.json().code).toBe(MODEL_NOT_CONNECTED_CODE);
  expect(host.proposals.get(proposalId).status).toBe('pending');

  const routineRunRefusal = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/routines/${routine.id}/run`,
    payload: { requestId: 'routine-req-1' },
  });
  expect(routineRunRefusal.statusCode).toBe(409);
  expect(routineRunRefusal.json().code).toBe(MODEL_NOT_CONNECTED_CODE);

  expect(host.tasks.list()).toHaveLength(tasksBefore);
  expect(outboxCount(host)).toBe(0);
  expect(requestCount(host)).toBe(requestsBefore);
  expect(host.metrics().modelRequests).toBe(callsBefore);

  // Connect live provider -> same requestIds succeed.
  await connectSynthetic(host);

  const groupOk = await http.inject({
    method: 'POST',
    url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '请同步进度', requestId: 'grp-req-1', mentions: [] },
  });
  expect(groupOk.statusCode).toBe(202);
  await host.waitForTask((groupOk.json() as { taskId: string }).taskId, WAIT_MS);

  const retryReplyOk = await http.inject({
    method: 'POST',
    url: `/api/tasks/${replySourceId}/retry-reply`,
    payload: { requestId: 'reply-req-1' },
  });
  expect(retryReplyOk.statusCode).toBe(202);
  await host.waitForTask((retryReplyOk.json() as { taskId: string }).taskId, WAIT_MS);

  const retrySimOk = await http.inject({
    method: 'POST',
    url: `/api/tasks/${simTaskId}/retry-simulation`,
    payload: { requestId: 'sim-req-1' },
  });
  expect(retrySimOk.statusCode).toBe(202);
  await host.waitForTask((retrySimOk.json() as { taskId: string }).taskId, WAIT_MS);

  const answerOk = await http.inject({
    method: 'POST',
    url: `/api/questions/${questionId}/answer`,
    payload: { answers: { scope: '本周' }, expectedRevision: 1, requestId: 'q-req-1' },
  });
  expect(answerOk.statusCode).toBe(202);
  const answerTaskId = (answerOk.json() as { task: { taskId: string } }).task.taskId;
  await host.waitForTask(answerTaskId, WAIT_MS);
  expect(host.store.get<UserQuestion>(QUESTION_KIND, questionId)?.status).toBe('answered');

  const proposalOk = await http.inject({
    method: 'POST',
    url: `/api/proposals/${proposalId}/confirm`,
    payload: { requestId: 'prop-req-1' },
  });
  expect(proposalOk.statusCode).toBe(200);
  expect(host.proposals.get(proposalId).status).toBe('confirmed');

  const routineOk = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/routines/${routine.id}/run`,
    payload: { requestId: 'routine-req-1' },
  });
  expect(routineOk.statusCode).toBe(202);
});

test('pure bot, routine, library, skill, memory, goal, and non-task proposal management stays usable when unconfigured', async () => {
  const { app: host, server: http } = await openWithServer();
  expect(host.models.availability().mode).toBe('unconfigured');

  const botRes = await http.inject({
    method: 'POST',
    url: '/api/bots',
    payload: { requestId: 'bot-create-1', name: '策划助手', purpose: '负责周报与活动策划' },
  });
  expect(botRes.statusCode).toBe(201);
  const botId = (botRes.json() as { bot: { botId: string } }).bot.botId;

  const routineRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${botId}/routines`,
    payload: { requestId: 'routine-create-1', name: '每周五总结', prompt: '整理本周工作', intervalMinutes: 60 },
  });
  expect(routineRes.statusCode).toBe(201);

  const noteRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${botId}/library`,
    payload: { requestId: 'note-create-1', title: '参考材料', content: '基线数据' },
  });
  expect(noteRes.statusCode).toBe(201);

  const skillRes = await http.inject({
    method: 'POST',
    url: '/api/skills',
    payload: {
      requestId: 'skill-create-1',
      name: '周报模板',
      whenToUse: '整理周报时',
      body: '按重点和下周计划两段输出',
    },
  });
  expect(skillRes.statusCode).toBe(201);

  const memoryRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${botId}/memories`,
    payload: { requestId: 'memory-create-1', content: '输出使用要点列表' },
  });
  expect(memoryRes.statusCode).toBe(201);

  const goalRes = await http.inject({
    method: 'POST',
    url: '/api/groups',
    payload: { requestId: 'group-create-usable-1', name: '策划讨论群', memberBotIds: [botId] },
  });
  expect(goalRes.statusCode).toBe(201);

  // Non-task proposal confirmation (create_bot) still applies cleanly.
  const propId = 'prop-create-bot-1';
  host.store.put('action-proposal', propId, {
    proposalId: propId,
    taskId: 'seed-task-1',
    botId,
    tool: 'create_bot',
    args: { name: '审校助手', purpose: '检查错别字与格式' },
    summary: '创建审校助手',
    status: 'pending',
    createdAt: new Date().toISOString(),
  });
  const confirmBot = await http.inject({
    method: 'POST',
    url: `/api/proposals/${propId}/confirm`,
    payload: { requestId: 'confirm-bot-1' },
  });
  expect(confirmBot.statusCode).toBe(200);
  expect(host.bots.list().some(b => b.name === '审校助手')).toBe(true);
});

test('distinguishes unreadable credentials and configured outage/reauth from unconfigured', async () => {
  const { provider } = syntheticProvider();
  const empty = emptyCatalogProvider();
  const { app: host, server: http, dataDir } = await openWithServer({
    testProviders: [provider, empty],
    testSimulation: true,
  });

  // 1. Corrupt credentials.json must NOT be coerced to empty/simulation even with testSimulation: true.
  await writeFile(join(dataDir, 'credentials.json'), '{not-valid-json', { mode: 0o600 });
  await host.models.refreshCatalog();
  expect(host.models.availability()).toMatchObject({ mode: 'unavailable', canRun: false });

  const main = host.bots.list().find(bot => bot.isMain)!;
  const corruptRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '测试坏凭据', requestId: 'corrupt-cred-1' },
  });
  expect(corruptRes.statusCode).toBe(409);
  expect(corruptRes.json().code).toBe(MODEL_UNAVAILABLE_CODE);

  // 2. Unreadable credentials via status() poll without refreshCatalog() is also detected.
  await chmod(join(dataDir, 'credentials.json'), 0o000).catch(() => {});
  const modelsPoll = await http.inject({ method: 'GET', url: '/api/models' });
  expect(modelsPoll.json().availability.mode).toBe('unavailable');
  await chmod(join(dataDir, 'credentials.json'), 0o600).catch(() => {});

  // 3. Valid credentials for a provider with no usable routes -> unavailable (NOT unconfigured/simulation).
  await writeFile(join(dataDir, 'credentials.json'), '{}', { mode: 0o600 });
  await host.models.saveApiKey('empty-provider', 'synthetic-token');
  expect(host.models.availability()).toMatchObject({ mode: 'unavailable', canRun: false });
  const emptyRouteRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '测试无路由', requestId: 'empty-route-1' },
  });
  expect(emptyRouteRes.statusCode).toBe(409);
  expect(emptyRouteRes.json().code).toBe(MODEL_UNAVAILABLE_CODE);

  // 4. Connected provider marked needsReauth -> unavailable.
  await host.models.disconnect('empty-provider');
  await connectSynthetic(host);
  expect(host.models.availability().mode).toBe('live');
  host.models.health.markNeedsReauth('synthetic-live', new Date());
  expect(host.models.availability()).toMatchObject({ mode: 'unavailable', canRun: false });
  const reauthRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '测试失效授权', requestId: 'reauth-1' },
  });
  expect(reauthRes.statusCode).toBe(409);
  expect(reauthRes.json().code).toBe(MODEL_UNAVAILABLE_CODE);
});

test('direct low-level TaskService constructor preserves legacy behavior without host availability guard', async () => {
  const lowDir = join(dir, 'low-level');
  await openApplication({ dataDir: lowDir }).then(a => a.close());
  const store = new ProductStore(join(lowDir, 'product.sqlite'));
  try {
    const bots = new BotService(store);
    const main = bots.list().find(bot => bot.isMain)!;
    const service = new TaskService(store, bots, 12, 1);
    const task = service.send(main.botId, '底层测试', 'low-req-1');
    expect(task.taskId).toBeTruthy();
    expect(task.prompt).toBe('底层测试');
  } finally {
    store.close();
  }
});

test('a running parent records a refused handoff when its cached route outlives readable credentials', async () => {
  const { handle, provider } = syntheticProvider();
  const { app: host, server: http, dataDir } = await openWithServer({ testProviders: [provider] });
  await connectSynthetic(host);
  const selected = { providerId: provider.id, modelId: 'live-1' };
  host.models.updateModelPreference(selected);
  const main = host.bots.list().find(bot => bot.isMain)!;
  const specialist = host.bots.create({ name: '小研', purpose: '整理资料' }, 'research').bot;
  const prompt = '让小研整理这次资料';
  handle.appendResponses([
    async () => {
      await writeFile(join(dataDir, 'credentials.json'), '{invalid-json', { mode: 0o600 });
      await host.models.refreshCatalog();
      const delegation = { botId: specialist.botId, objective: '整理这次资料' };
      return fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
        instruction: prompt,
        delegations: [delegation],
      }), { stopReason: 'toolUse' });
    },
    fauxAssistantMessage(fauxText('交办未执行。')),
  ]);

  const sent = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: prompt, requestId: 'lost-credentials' },
  });
  expect(sent.statusCode).toBe(202);
  const { taskId } = sent.json<{ taskId: string }>();
  await host.waitForTask(taskId, WAIT_MS);
  const availability = host.models.availability();
  expect(availability).toMatchObject({ canRun: false, mode: 'unavailable' });
  const parent = host.tasks.get(taskId);
  expect(parent.modelRoute?.candidates).toEqual([expect.objectContaining(selected)]);
  expect(parent.delegationRefusals).toEqual([{ botId: specialist.botId, reason: availability.reason }]);
  expect(host.tasks.children(taskId)).toEqual([]);
  expect(host.tasks.chat(specialist.botId)).toEqual([]);
  expect(outboxCount(host)).toBe(1);
  expect(host.store.db.prepare('SELECT DISTINCT run_id FROM calls').all()).toEqual([{ run_id: taskId }]);
});

test('a legacy live parent cannot lend its model to a new handoff and a saved child keeps its own route on replay', async () => {
  const current = { providerId: 'selected-service', modelId: 'selected-chat' };
  const original = { providerId: 'synthetic-live', modelId: 'live-1' };
  const providers = [syntheticProvider().provider, syntheticProvider(current.providerId, current.modelId).provider];
  const { app: host } = await openWithServer({ testProviders: providers });
  await connectSynthetic(host, original.providerId);
  await connectSynthetic(host, current.providerId);
  host.models.updateModelPreference(original);
  const main = host.bots.list().find(bot => bot.isMain)!;
  const specialist = host.bots.create({ name: '小研', purpose: '整理资料' }, 'research').bot;
  const parent = host.tasks.send(main.botId, '让小研整理这次资料', 'legacy-parent');
  const legacy = { mode: 'chatgpt' as const, ...original };
  host.tasks.patch(parent.taskId, { modelRoute: undefined, model: legacy });
  host.models.updateModelPreference(current);
  host.models.health.markNeedsReauth(current.providerId, new Date());

  const args = { botId: specialist.botId, objective: '整理这次资料' };
  const handoff = () => host.handoffs.admit(parent.taskId, args);
  const key = `handoff:${parent.taskId}:${specialist.botId}`;
  expect(handoff).toThrowError(expect.objectContaining({ statusCode: 409, code: MODEL_UNAVAILABLE_CODE }));
  expect(host.tasks.children(parent.taskId)).toEqual([]);
  expect(host.tasks.get(parent.taskId).delegations).toBeUndefined();
  expect(host.store.onceResult(key)).toBeUndefined();
  expect(host.tasks.chat(specialist.botId)).toEqual([]);
  expect(outboxCount(host)).toBe(1);
  expect(host.store.liveCalls()).toBe(0);

  host.models.health.clearProvider(current.providerId);
  const child = handoff();
  expect(child.modelRoute?.candidates).toEqual([expect.objectContaining(current)]);
  expect(host.tasks.get(parent.taskId).model).toEqual(legacy);
  host.models.health.markNeedsReauth(current.providerId, new Date());
  expect(handoff()).toEqual(child);
  // Older stores can have the child without its per-assistant request row.
  host.store.db.prepare('DELETE FROM requests WHERE key=?').run(key);
  expect(handoff()).toEqual(child);
  expect(host.tasks.children(parent.taskId)).toEqual([child]);
  expect(host.tasks.chat(specialist.botId)).toHaveLength(1);
  expect(outboxCount(host)).toBe(2);
  expect(host.store.liveCalls()).toBe(0);
});

test('legacy settings/model chatgpt does not bypass unconfigured, disconnect-last, needsReauth, or bogus checks', async () => {
  const { handle, provider } = syntheticProvider();
  handle.appendResponses([
    fauxAssistantMessage(fauxText('已连接后回复')),
    fauxAssistantMessage(fauxText('合法路由回复')),
  ]);
  const empty = emptyCatalogProvider();
  const { app: host, server: http } = await openWithServer({
    testProviders: [provider, empty],
  });
  const main = host.bots.list().find(bot => bot.isMain)!;

  // Seed legacy settings/model (non-deprecated chatgpt), budget, and a historical legacy task.
  const legacyModel = { mode: 'chatgpt', providerId: 'synthetic-live', modelId: 'live-1' };
  const legacyBudget = { dailyLiveRequests: 88, perTaskRequests: 9 };
  host.store.put('settings', 'model', legacyModel);
  host.store.put('settings', 'model-budget', legacyBudget);
  const now = new Date().toISOString();
  host.store.put('task', 'hist-legacy-1', {
    taskId: 'hist-legacy-1',
    runId: 'hist-legacy-1',
    botId: main.botId,
    revision: 1,
    prompt: '历史旧模型任务',
    botSnapshot: main,
    history: [],
    status: 'succeeded',
    phase: '模型回复已保存',
    maxRequests: 9,
    delayMs: 1,
    createdAt: now,
    updatedAt: now,
    origin: 'chat',
    response: '历史旧模型回答',
    model: legacyModel,
  });

  // 1. Production with no credentials MUST stay unconfigured despite legacy settings/model.
  expect(host.models.availability()).toMatchObject({ mode: 'unconfigured', canRun: false });
  const initialStatus = await http.inject({ method: 'GET', url: '/api/status' });
  expect(initialStatus.json()).toMatchObject({ mode: 'unconfigured', provider: 'none' });
  const noCredsRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '无凭据旧设置测试', requestId: 'legacy-nocred-1' },
  });
  expect(noCredsRes.statusCode).toBe(409);
  expect(noCredsRes.json().code).toBe(MODEL_NOT_CONNECTED_CODE);
  host.store.put('task', 'hist-simulation-legacy-setting', {
    ...host.tasks.get('hist-legacy-1'),
    taskId: 'hist-simulation-legacy-setting',
    runId: 'hist-simulation-legacy-setting',
    model: { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' },
  });
  const legacyRetry = await http.inject({
    method: 'POST', url: '/api/tasks/hist-simulation-legacy-setting/retry-simulation',
    payload: { requestId: 'legacy-settings-cannot-authorize-retry' },
  });
  expect(legacyRetry.statusCode).toBe(409);
  expect(legacyRetry.json().code).toBe(MODEL_NOT_CONNECTED_CODE);
  expect(host.tasks.get('hist-simulation-legacy-setting').simulationRetryTaskId).toBeUndefined();

  // Legacy settings/model, budget, and historical legacy task remain intact.
  expect(host.store.get('settings', 'model')).toEqual(legacyModel);
  expect(host.store.get('settings', 'model-budget')).toEqual(legacyBudget);
  expect(host.tasks.get('hist-legacy-1').model).toEqual(legacyModel);

  // 2. Connect synthetic-live -> usable route works, then disconnect last -> unconfigured again.
  await connectSynthetic(host);
  expect(host.models.availability()).toEqual({ mode: 'live', canRun: true });
  const liveOk = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '连接后发消息', requestId: 'legacy-connected-1' },
  });
  expect(liveOk.statusCode).toBe(202);
  await host.waitForTask((liveOk.json() as { taskId: string }).taskId, WAIT_MS);

  await host.models.disconnect('synthetic-live');
  expect(host.store.get('settings', 'model')).toEqual(legacyModel);
  expect(host.models.availability()).toMatchObject({ mode: 'unconfigured', canRun: false });
  const afterDisconnect = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '断开后不能沿用旧字段', requestId: 'legacy-disconnect-1' },
  });
  expect(afterDisconnect.statusCode).toBe(409);
  expect(afterDisconnect.json().code).toBe(MODEL_NOT_CONNECTED_CODE);

  // 3. Connected then marked needsReauth -> unavailable (NOT live via legacy settings/model).
  await connectSynthetic(host);
  host.models.health.markNeedsReauth('synthetic-live', new Date());
  expect(host.models.availability()).toMatchObject({ mode: 'unavailable', canRun: false });
  const reauthRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '失效授权旧设置测试', requestId: 'legacy-reauth-1' },
  });
  expect(reauthRes.statusCode).toBe(409);
  expect(reauthRes.json().code).toBe(MODEL_UNAVAILABLE_CODE);

  // 4. Bogus provider + model in legacy settings/model.
  await host.models.disconnect('synthetic-live');
  host.store.put('settings', 'model', { mode: 'chatgpt', providerId: 'bogus-provider', modelId: 'bogus-model' });
  expect(host.models.availability()).toMatchObject({ mode: 'unconfigured', canRun: false });

  await host.models.saveApiKey('empty-provider', 'synthetic-token');
  expect(host.models.availability()).toMatchObject({ mode: 'unavailable', canRun: false });
  const bogusEmptyRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '无效路由测试', requestId: 'legacy-bogus-empty-1' },
  });
  expect(bogusEmptyRes.statusCode).toBe(409);
  expect(bogusEmptyRes.json().code).toBe(MODEL_UNAVAILABLE_CODE);

  await connectSynthetic(host);
  expect(host.models.availability()).toEqual({ mode: 'live', canRun: true });
  const routedTaskRes = await http.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '合法路由忽略旧无效模型', requestId: 'legacy-bogus-live-1' },
  });
  expect(routedTaskRes.statusCode).toBe(202);
  const routedTaskId = (routedTaskRes.json() as { taskId: string }).taskId;
  await host.waitForTask(routedTaskId, WAIT_MS);
  const routedTask = host.tasks.get(routedTaskId);
  expect(routedTask.modelRoute?.candidates[0]).toMatchObject({ providerId: 'synthetic-live', modelId: 'live-1' });
  expect(routedTask.model).toBeUndefined();
});

test('refreshCatalog does not retry router.refresh in catch and enterprise credential read failure stays unavailable', async () => {
  let resolveCalls = 0;
  let shouldFailResolve = false;
  const { provider: base } = syntheticProvider('flaky-count', 'm1');
  const flakyProvider: Provider = {
    ...base,
    auth: {
      apiKey: {
        name: 'API Key',
        login: async () => ({ type: 'api_key', key: 'k' }),
        resolve: async ({ credential }) => {
          resolveCalls += 1;
          if (shouldFailResolve) throw new Error('boom');
          return credential?.type === 'api_key'
            ? { auth: { apiKey: credential.key }, source: 'stored credential' }
            : undefined;
        },
      },
    },
  };

  const { app: host, server: http, dataDir } = await openWithServer({
    testProviders: [flakyProvider],
    enterpriseApiKey: 'ent-fixed-key',
  });

  await host.models.saveApiKey('flaky-count', 'k');
  resolveCalls = 0;
  shouldFailResolve = true;
  await host.models.refreshCatalog();
  expect(resolveCalls).toBe(1);
  expect(host.models.availability()).toMatchObject({ mode: 'unavailable', canRun: false });

  shouldFailResolve = false;
  await host.models.disconnect('flaky-count');
  await writeFile(join(dataDir, 'credentials.json'), '{bad-json', { mode: 0o600 });
  const modelsRes = await http.inject({ method: 'GET', url: '/api/models' });
  expect(modelsRes.statusCode).toBe(200);
  expect(modelsRes.json().availability).toMatchObject({ mode: 'unavailable', canRun: false });
  expect(modelsRes.json().catalogError).toBeTruthy();
});

test('finishing after disconnect preserves the reply and skips automatic summary admission', async () => {
  const { handle, provider } = syntheticProvider();
  handle.appendResponses([
    fauxAssistantMessage(fauxText('第42条回复完成')),
    fauxAssistantMessage(fauxText('第42条正常回复')),
    fauxAssistantMessage(fauxText('摘要生成完成')),
  ]);

  let disconnectOnFinish = true;
  let hostRef: Application | undefined;
  const { app: host } = await openWithServer({
    testProviders: [provider],
    testHooks: {
      beforeProjection: async () => {
        if (disconnectOnFinish) {
          disconnectOnFinish = false;
          await hostRef!.models.disconnect('synthetic-live');
        }
      },
    },
  });
  hostRef = host;

  await connectSynthetic(host);
  await host.models.updateContext({ autoSummary: true });
  const main = host.bots.list().find(bot => bot.isMain)!;

  for (let i = 1; i <= 40; i += 1) {
    host.store.message(main.botId, i % 2 === 1 ? 'user' : 'assistant', `历史消息 ${i}`);
  }

  const chatTask = host.tasks.send(main.botId, '触发第41条用户消息', 'summary-disconnect-1');
  await host.waitForTask(chatTask.taskId, WAIT_MS);
  const settled = host.tasks.get(chatTask.taskId);
  expect(settled.status).toBe('succeeded');
  expect(settled.recoveryRetry).toBeUndefined();

  // No summary task, no summary-in-flight, no pending outbox, no summary created.
  expect(host.tasks.list().filter(t => t.origin === 'summary')).toHaveLength(0);
  expect(host.store.list('summary-in-flight')).toHaveLength(0);
  expect(outboxCount(host)).toBe(1);
  const pendingOutbox = host.store.db.prepare("SELECT COUNT(*) AS count FROM outbox WHERE state <> 'settled'").get() as {
    count: number;
  };
  expect(pendingOutbox.count).toBe(0);
  expect(host.summaries.getLatest(main.botId)).toBeUndefined();

  // Reconnect and send another chat message -> finish() succeeds and admits summary task cleanly.
  await connectSynthetic(host);
  const chatTask2 = host.tasks.send(main.botId, '重连后再发一条消息', 'summary-reconnect-1');
  await host.waitForTask(chatTask2.taskId, WAIT_MS);
  expect(host.tasks.get(chatTask2.taskId).status).toBe('succeeded');
  const summaryTasks = host.tasks.list().filter(t => t.origin === 'summary');
  expect(summaryTasks).toHaveLength(1);
  await host.waitForTask(summaryTasks[0].taskId, WAIT_MS);
  expect(host.summaries.getLatest(main.botId)).toBeDefined();
});
