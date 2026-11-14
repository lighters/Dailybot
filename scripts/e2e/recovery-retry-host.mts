// Synthetic failures only; admission, Pi/Faux, durable results, projection and cancellation stay real.
import { basename, resolve } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';

const dataDir = process.argv[2];
if (!dataDir || !basename(resolve(dataDir)).startsWith('dailybot-e2e-')) {
  throw new Error('Expected a fresh dailybot-e2e-* temporary directory');
}
const port = Number(process.env.DAILYBOT_E2E_PORT ?? process.env.DAILYBOT_PORT ?? '4391');
let now = new Date('2026-11-02T04:00:00.000Z');
const released = new Set<string>();
const attempts = new Map<string, number>();
const modelAttempts = new Map<string, number>();
const app: Awaited<ReturnType<typeof openApplication>> = await openApplication({
  dataDir,
  delayMs: 1,
  testSimulation: true,
  listenPort: port,
  dispatcherNow: () => new Date(now),
  testHooks: {
    afterConversation: runId => {
      const task = app.tasks.active().find(record => record.runId === runId);
      if (task?.prompt.startsWith('合成运行时等待') && !released.has(task.taskId)) {
        attempts.set(task.taskId, (attempts.get(task.taskId) ?? 0) + 1);
        throw new Error('Synthetic runtime interruption');
      }
    },
    beforeProjection: taskId => {
      const task = app.tasks.get(taskId);
      if (task.prompt.startsWith('合成投影等待') && !released.has(taskId)) {
        attempts.set(taskId, (attempts.get(taskId) ?? 0) + 1);
        throw new Error('Synthetic projection interruption');
      }
    },
    beforeFauxReply: runId => {
      const task = app.tasks.active().find(record => record.runId === runId);
      if (!task) throw new Error('Synthetic task missing');
      modelAttempts.set(task.taskId, (modelAttempts.get(task.taskId) ?? 0) + 1);
      if (task.prompt.startsWith('合成模型失败')) throw new Error('Synthetic model response failure');
    },
  },
});
const server = await createHttpServer(app, { dataDir });
// These bounded controls exist only in this isolated fixture, never in product routes.
server.get<{ Querystring: { taskId: string } }>('/__e2e/recovery-state', {
  schema: { querystring: {
    type: 'object', additionalProperties: false, required: ['taskId'],
    properties: { taskId: { type: 'string', minLength: 1, maxLength: 160 } },
  } },
}, async request => {
  const mappings = await app.runtime.mappingCount();
  const task = app.tasks.get(request.query.taskId);
  return {
    task,
    now: now.toISOString(),
    calls: app.store.calls(task.runId),
    attempts: attempts.get(task.taskId) ?? 0,
    modelAttempts: modelAttempts.get(task.taskId) ?? 0,
    mappings,
    replies: app.store.taskMessageIds(task.taskId, 'assistant').length,
  };
});
server.post<{ Body: { taskId: string; action: 'release' | 'advance' | 'tick' } }>('/__e2e/recovery-control', {
  schema: { body: {
    type: 'object', additionalProperties: false, required: ['taskId', 'action'],
    properties: {
      taskId: { type: 'string', minLength: 1, maxLength: 160 },
      action: { type: 'string', enum: ['release', 'advance', 'tick'] },
    },
  } },
}, async request => {
  const task = app.tasks.get(request.body.taskId);
  if (request.body.action === 'release') released.add(task.taskId);
  if (request.body.action === 'advance') {
    // Cancelled/failed records have no deadline; a bounded day jump tests that they stay terminal.
    now = new Date(task.recoveryRetry ? Date.parse(task.recoveryRetry.nextAttemptAt) + 1 : now.getTime() + 86_400_000);
  }
  app.dispatcher.tick();
  return { now: now.toISOString() };
});
await server.listen({ host: '127.0.0.1', port });
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  await server.close();
  await app.close();
};
process.once('SIGTERM', () => { void close(); });
process.once('SIGINT', () => { void close(); });
