import { mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Use compiled modules so red and green runs exercise the exact build, never a mixture with edited source.
const root = resolve(import.meta.dirname, '../..');
const moduleAt = (path: string) => import(pathToFileURL(join(root, 'dist/server', path)).href);
const { ProductStore } = await moduleAt('storage/product-store.js');
const { BotService } = await moduleAt('bots/service.js');
const { TaskService } = await moduleAt('tasks/service.js');
const { DeliverableService } = await moduleAt('tasks/deliverables.js');
const { openApplication } = await moduleAt('app/bootstrap.js');
const { createHttpServer } = await moduleAt('api/routes.js');
const output = process.argv[2];
if (!output) throw new Error('Usage: node --import tsx scripts/e2e/results-saved-host.mts <manifest.json>');
const running: { close: () => Promise<void> }[] = [];
const manifest = { createdAt: new Date().toISOString(), fixtures: [] as object[] };
for (const scenario of ['candidates', 'overflow', 'filters', 'inbox']) {
  const dataDir = await mkdtemp('/tmp/dailybot-results-saved-');
  const store = new ProductStore(join(dataDir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  const deliverables = new DeliverableService(store);
  tasks.setDeliverableService(deliverables);
  const alpha = bots.create({ name: '验收甲', purpose: '仅供合成果验收' }, `${scenario}-alpha`).bot;
  const beta = bots.create({ name: '验收乙', purpose: '仅供合成果验收' }, `${scenario}-beta`).bot;
  const records: object[] = [];
  function result(botId: string, title: string, saved: boolean, at: string) {
    const task = tasks.send(botId, `合成验收：${title}`, `${scenario}-${title}`);
    tasks.finish(task.taskId, 'succeeded', `# ${title}\n\n仅为合成验收资料，3项完成，1项待核。`);
    if (saved) deliverables.setSaved(tasks.get(task.taskId), true);
    const record = deliverables.forTask(task.taskId);
    // Deliberately distinct dates test Shanghai boundaries and state selection before pagination.
    store.put('deliverable', record.id, { ...record, createdAt: at });
    records.push({ taskId: task.taskId, botId, title, saved, at });
  }
  if (scenario === 'candidates') {
    result(alpha.botId, '候选晨报甲', false, '2026-10-23T01:00:00.000Z');
    result(beta.botId, '候选晨报乙', false, '2026-10-23T02:00:00.000Z');
  } else if (scenario === 'overflow') {
    result(alpha.botId, '旧保存验收重点', true, '2026-10-20T01:00:00.000Z');
    for (let index = 0; index < 55; index += 1) {
      result(beta.botId, `较新候选${index}`, false, new Date(Date.UTC(2026, 9, 23, 1, index)).toISOString());
    }
  } else {
    result(alpha.botId, '青鸟保存甲', true, '2026-10-20T16:00:00.000Z');
    result(alpha.botId, '青鸟候选甲', false, '2026-10-20T16:00:00.000Z');
    result(beta.botId, '白鹭保存乙', true, '2026-10-21T16:00:00.000Z');
    result(beta.botId, '白鹭候选乙', false, '2026-10-21T16:00:00.000Z');
    if (scenario === 'inbox') {
      const task = tasks.send(beta.botId, '合成计划结果', 'seed-routine', { origin: 'routine', routineExecution: {
        routineId: 'synthetic-plan', routineName: '合成周报计划', scheduledAt: new Date().toISOString(), revision: 1,
      } });
      tasks.finish(task.taskId, 'succeeded', '合成计划已完成，仍有一项待核。');
      const nextRunAt = new Date(Date.now() + 86_400_000).toISOString();
      store.put('bot-routine', 'synthetic-plan', {
        id: 'synthetic-plan', botId: beta.botId, name: '合成周报计划', prompt: '仅供验收', revision: 1,
        paused: false, nextRunAt, schedule: { kind: 'once', at: nextRunAt },
      });
    }
  }
  store.close();
  const app = await openApplication({ dataDir, delayMs: 1 });
  const server = await createHttpServer(app, { dataDir });
  await server.listen({ host: '127.0.0.1', port: 0 });
  running.push({ close: async () => { await server.close(); await app.close(); } });
  const address = server.server.address();
  if (!address || typeof address === 'string') throw new Error('Expected isolated TCP listener');
  manifest.fixtures.push({ scenario, base: `http://127.0.0.1:${address.port}`, dataDir, alpha, beta, records });
}
await writeFile(output, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(output);
const close = async () => { for (const entry of running) await entry.close(); process.exit(0); };
process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
