/**
 * node --import tsx scripts/refresh-bench.ts [tasks=4000] [samples=25] [bots=10]. Run the same file on both revisions.
 * One v12 store open (including any backup and migration), then repeated application opens and Fastify injections.
 * Same process and machine, three warm-ups per case. The two HTTP batches follow App.refresh, without browser or model time.
 */
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication } from '../src/app/bootstrap.js';
import { FauxSearchProvider } from '../src/connectors/search.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import { productMigrations } from '../src/storage/migrations.js';
import { ProductStore } from '../src/storage/product-store.js';
import { DeliverableService } from '../src/tasks/deliverables.js';

const [tasks = 4000, samples = 25, bots = 10] = process.argv.slice(2).map(Number);
const date = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 3_600_000).toISOString();

/** The HTTP fixture keeps deterministic row IDs. Browser runs also exercise full message events and step loading. */
export function seedWorkspace(path: string, tasks: number, bots: number, mode: 'http' | 'browser' = 'http') {
  const browser = mode === 'browser';
  const latest: { id: string; tail: string }[] = [];
  const store = new ProductStore(path, { steps: productMigrations.filter(step => step.to <= 12) });
  const results = new DeliverableService(store);
  const message = store.db.prepare('INSERT INTO messages(id,bot_id,task_id,role,content,created_at) VALUES(?,?,?,?,?,?)');
  const call = store.db.prepare('INSERT INTO calls(id,run_id,status,created_at,provider) VALUES(?,?,?,?,?)');
  try {
    store.transaction(() => {
      const assistants = Array.from({ length: bots }, (_, i) => {
        const bot: BotDefinition = {
          botId: `bot-${i}`, ownerId: 'local-owner', name: `助手 ${i}`, purpose: '整理会议记录', profileVersion: 1,
          status: 'active', pinned: !i, hidden: false, isMain: !i, color: '#168a83', createdAt: date(0), updatedAt: date(0),
        };
        store.put('bot', bot.botId, bot);
        return { bot, history: [] as TaskRecord['history'] };
      });
      for (let i = 0; i < tasks; i++) {
        const { bot, history } = assistants[i % bots];
        const taskId = browser ? `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` : `task-${i}`;
        const prompt = `请整理第 ${i} 次例会的决定、负责人和待确认事项。`;
        const notes = '对照上期行动清单，核对试点反馈和下一轮评审安排。'.repeat(12);
        const target = browser && i >= tasks - bots;
        const tail = browser ? `第${i}次收尾核对完毕。` : '';
        const response = (i % 7 || target ? `# 第 ${i} 次例会\n${notes}` : '没有新增事项。') + tail;
        if (target) latest[i % bots] = { id: taskId, tail };
        const task: TaskRecord = {
          taskId, runId: taskId, revision: 1, botId: bot.botId, botSnapshot: bot, history: history.slice(-20), origin: 'chat',
          status: 'succeeded', phase: '已完成', prompt, response, maxRequests: 12, delayMs: 0, createdAt: date(i), updatedAt: date(i),
        };
        if (browser) store.message(bot.botId, 'user', prompt, taskId);
        store.put('task', taskId, task);
        if (browser) {
          store.put('task-step', `${taskId}:tool`, {
            taskId, toolCallId: 'tool', toolName: 'simulate_work', label: `合成步骤${i}`,
            status: 'succeeded', startedAt: date(i), finishedAt: date(i),
          });
          store.message(bot.botId, 'assistant', response, taskId);
        }
        const result = results.record(task, response);
        if (result && !target && i % 9 === 0) store.put('deliverable', result.id, { ...result, excluded: false });
        for (const [role, text] of [['user', prompt], ['assistant', response]]) {
          if (!browser) message.run(`${taskId}-${role}`, bot.botId, taskId, role, text, date(i));
          history.push({ role, content: text });
        }
        // Synthetic ledger rows only. No provider, credentials or external requests.
        for (let n = 0; n <= i % 3; n++) call.run(`${i}-${n}`, taskId, 'done', date(i), i % 13 ? 'fixture' : 'faux');
      }
    });
    return { latest, tasks, bots, calls: store.calls(), events: store.latestEventSeq(), schema: store.schemaVersion() };
  } finally {
    store.close();
  }
}

async function measure<T>(fn: () => Promise<T>, teardown?: (value: T) => Promise<void>) {
  const values: number[] = [];
  for (let i = -3; i < samples; i++) {
    const start = performance.now();
    const value = await fn();
    if (i >= 0) values.push(performance.now() - start);
    await teardown?.(value);
  }
  values.sort((a, b) => a - b);
  const percentile = (p: number) => Number(values[Math.ceil(samples * p) - 1].toFixed(3));
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

async function benchmark(root: string) {
  const dataDir = join(root, 'workspace');
  mkdirSync(dataDir);
  const path = join(dataDir, 'product.sqlite');
  seedWorkspace(path, tasks, bots);
  const beforeBytes = statSync(path).size;
  const start = performance.now();
  const upgraded = new ProductStore(path);
  const schema = upgraded.schemaVersion();
  upgraded.close();
  const storeOpenMs = Number((performance.now() - start).toFixed(2));
  const afterBytes = statSync(path).size;
  const backups = join(dataDir, 'backups');
  const backupBytes = existsSync(backups) ? readdirSync(backups).reduce((n, file) => n + statSync(join(backups, file)).size, 0) : 0;
  const open = () => openApplication({
    dataDir, computerHome: root, connectorPlugins: [], searchProvider: new FauxSearchProvider(), testSimulation: true,
  });
  const warmOpen = await measure(open, app => app.close());
  const app = await open();
  try {
    const server = await createHttpServer(app);
    try {
      await server.ready();
      const globals = ['/api/bots', '/api/status', '/api/groups', '/api/pending', '/api/goals'];
      const context = ['details', 'capabilities', 'attachments', 'chat'].map(name => `/api/bots/bot-0/${name}`);
      const get = async (url: string) => {
        const res = await server.inject(url);
        assert.equal(res.statusCode, 200, url);
        return res.body;
      };
      const batch = (urls: string[]) => Promise.all(urls.map(get));
      const payloads = await batch([...globals, ...context]);
      assert.equal(JSON.parse(payloads[0]).bots.length, bots);
      assert.equal(JSON.parse(payloads[1]).modelRequests, app.store.calls());
      assert.equal(JSON.parse(payloads[5]).responsibility.latestTask.taskId, `task-${Math.floor((tasks - 1) / bots) * bots}`);
      const digest = createHash('sha256').update(JSON.stringify(payloads)).digest('hex');
      const responseBytes = payloads.reduce((sum, body) => sum + Buffer.byteLength(body), 0);
      // Count prepare calls outside timing. The page includes saved results and their normal visibility checks.
      const db = app.store.db;
      const prepare = db.prepare;
      let chatPrepares = 0;
      db.prepare = sql => { chatPrepares++; return prepare.call(db, sql); };
      try {
        assert.equal(await get(context[3]), payloads.at(-1));
      } finally {
        db.prepare = prepare;
      }
      const ms = {
        warmOpen,
        bots: await measure(() => get(globals[0])),
        status: await measure(() => get(globals[1])),
        details: await measure(() => get(context[0])),
        chat: await measure(() => get(context[3])),
        globalReads: await measure(() => batch(globals)),
        fullRefresh: await measure(async () => { await batch(globals); await batch(context); }),
      };
      console.log(JSON.stringify({
        node: process.version, tasks, calls: app.store.calls(), bots, samples, schema, beforeBytes, afterBytes, backupBytes,
        storeOpenMs, chatPrepares, responseBytes, digest, ms,
      }, null, 2));
    } finally {
      await server.close();
    }
  } finally {
    await app.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert([tasks, samples, bots].every(value => Number.isSafeInteger(value) && value > 0) && tasks >= bots);
  const root = mkdtempSync(join(tmpdir(), 'dailybot-refresh-'));
  try {
    await benchmark(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
