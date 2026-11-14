import { renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Provider } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai/providers/faux';
import { openApplication } from '../src/app/bootstrap.js';
import { isLiveTask } from '../src/contracts/domain.js';
import { ModelAdmissionError } from '../src/contracts/model-availability.js';
import { FileCredentials } from '../src/models/credentials.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from './worker-deadline.js';

const CONTEXT_WINDOW = 128_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const [mode, dataDir, scenario, barrierFile, extraArg] = process.argv.slice(2);

if (mode !== 'seed' && mode !== 'recover') {
  throw new Error('Expected seed or recover mode');
}
if (!dataDir || !isAbsolute(dataDir)) {
  throw new Error('An explicit isolated absolute data directory is required');
}
if (!['historical-finished', 'active-single', 'handoff-after-connect'].includes(scenario)) {
  throw new Error(`Unknown scenario: ${scenario}`);
}
if (!barrierFile || !isAbsolute(barrierFile)) {
  throw new Error('An explicit absolute barrier file path is required');
}

function writeJsonFile(filePath: string, payload: unknown): void {
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(payload), 'utf8');
  renameSync(tempPath, filePath);
}

function liveTestProvider() {
  let calls = 0;
  const handle = fauxProvider({
    provider: 'synthetic-live',
    models: [
      {
        id: 'live-1',
        reasoning: false,
        contextWindow: CONTEXT_WINDOW,
        cost: { ...ZERO_COST, input: 1, output: 1 },
      },
    ],
  });
  handle.appendResponses([
    fauxAssistantMessage(fauxText('新对话使用真实模型回复')),
    fauxAssistantMessage(fauxText('真实模型备选回复')),
  ]);
  const baseStream = handle.provider.streamSimple.bind(handle.provider);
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
    streamSimple: (model, context, options) => {
      calls += 1;
      return baseStream(model, context, options);
    },
  };
  return { provider, callCount: () => calls };
}

async function runSeed() {
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  if (scenario !== 'historical-finished') {
    keepAlive = setInterval(() => {}, WORKER_MESSAGE_TIMEOUT_MS);
  }
  const stall = () => new Promise<void>(() => {});
  let seededTaskId = '';

  const hooks: TestHooks = scenario === 'active-single'
    ? {
        beforeProjection: async runId => {
          const task = app.tasks.get(seededTaskId || runId);
          writeJsonFile(barrierFile, {
            event: 'boundary',
            taskId: task.taskId,
            runId: task.runId,
            conversationId: task.conversationId,
            modelRequests: app.metrics().modelRequests,
          });
          await stall();
        },
      }
    : scenario === 'handoff-after-connect'
      ? {
          afterConversation: async runId => {
            if (seededTaskId && runId !== seededTaskId) return;
            const task = app.tasks.get(seededTaskId || runId);
            writeJsonFile(barrierFile, {
              event: 'boundary',
              taskId: task.taskId,
              runId: task.runId,
            });
            await stall();
          },
        }
      : {};

  const app = await openApplication({
    dataDir,
    delayMs: 1,
    testSimulation: true,
    testHooks: hooks,
  });

  const main = app.bots.list().find(bot => bot.isMain)!;
  if (scenario === 'handoff-after-connect') {
    app.bots.create({ name: '研究专员', purpose: '负责调研分析本周项目进展' }, 'seed-create-spec-1');
    const parent = app.tasks.send(main.botId, '请交给研究专员整理本周进展', 'seed-handoff-1');
    seededTaskId = parent.taskId;
    await stall();
    return;
  }

  const task = app.tasks.send(main.botId, '生成一条历史模拟报告', `seed-${scenario}-1`);
  seededTaskId = task.taskId;

  if (scenario === 'active-single') {
    await stall();
    return;
  }

  await app.waitForTask(task.taskId, WORKER_MESSAGE_TIMEOUT_MS);
  const done = app.tasks.get(task.taskId);
  const resultFile = extraArg || `${barrierFile}.done.json`;
  writeJsonFile(resultFile, {
    taskId: done.taskId,
    runId: done.runId,
    conversationId: done.conversationId,
    response: done.response,
    modelRequests: app.metrics().modelRequests,
  });
  clearInterval(keepAlive);
  await app.close();
}

async function runRecover() {
  const originalTaskId = extraArg;
  if (!originalTaskId) throw new Error('Expected original taskId in recover mode');

  const live = scenario === 'handoff-after-connect' ? liveTestProvider() : undefined;
  if (scenario === 'handoff-after-connect') {
    await new FileCredentials(join(dataDir, 'credentials.json')).modify(
      'synthetic-live',
      async () => ({ type: 'api_key', key: 'synthetic-token' })
    );
  }

  const app = await openApplication({
    dataDir,
    delayMs: 1,
    testSimulation: false,
    ...(live ? { testProviders: [live.provider] } : {}),
  });

  try {
    await app.waitForTask(originalTaskId, WORKER_MESSAGE_TIMEOUT_MS);
    const parent = app.tasks.get(originalTaskId);
    const main = app.bots.list().find(bot => bot.isMain)!;

    if (scenario === 'historical-finished') {
      let rejectedCode: string | undefined;
      try {
        app.tasks.send(main.botId, '重启后无模型新消息', 'prod-reject-1');
      } catch (err) {
        if (err instanceof ModelAdmissionError) rejectedCode = err.code;
      }
      writeJsonFile(barrierFile, {
        event: 'recovered',
        task: parent,
        availability: app.models.availability(),
        modelRequests: app.metrics().modelRequests,
        liveRequests: app.metrics().liveRequests,
        rejectedCode,
      });
      return;
    }

    if (scenario === 'active-single') {
      let rejectedCode: string | undefined;
      try {
        app.tasks.send(main.botId, '重启后无模型新消息', 'prod-reject-2');
      } catch (err) {
        if (err instanceof ModelAdmissionError) rejectedCode = err.code;
      }
      writeJsonFile(barrierFile, {
        event: 'recovered',
        task: parent,
        availability: app.models.availability(),
        modelRequests: app.metrics().modelRequests,
        liveRequests: app.metrics().liveRequests,
        rejectedCode,
      });
      return;
    }

    // handoff-after-connect: wait for specialist child task(s) too.
    const children = (parent.delegations ?? []).map(d => app.tasks.get(d.childTaskId));
    for (const child of children) {
      await app.waitForTask(child.taskId, WORKER_MESSAGE_TIMEOUT_MS);
    }
    const finalChildren = (parent.delegations ?? []).map(d => app.tasks.get(d.childTaskId));
    const liveCallsBeforeNewChat = live!.callCount();
    const liveRequestsBeforeNewChat = app.metrics().liveRequests;

    // Newly submitted chat under connected host DOES use live provider.
    const freshLiveTask = app.tasks.send(main.botId, '新对话测试真实模型', 'fresh-live-after-sim-1');
    await app.waitForTask(freshLiveTask.taskId, WORKER_MESSAGE_TIMEOUT_MS);

    writeJsonFile(barrierFile, {
      event: 'recovered',
      task: app.tasks.get(originalTaskId),
      children: finalChildren,
      childIsLive: finalChildren.some(child => isLiveTask(child)),
      liveCallsBeforeNewChat,
      liveRequestsBeforeNewChat,
      freshLiveTask: app.tasks.get(freshLiveTask.taskId),
      liveCallsAfterNewChat: live!.callCount(),
    });
  } finally {
    await app.close();
  }
}

if (mode === 'seed') {
  runSeed().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  const hold = setInterval(() => {}, WORKER_MESSAGE_TIMEOUT_MS);
  runRecover()
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => {
      clearInterval(hold);
    });
}
