import { DatabaseSync } from 'node:sqlite';
import { resolve, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { openApplication } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { ProductStore } from '../src/storage/product-store.js';
import type { TaskRecord, BotDefinition } from '../src/contracts/domain.js';

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Number(sorted[index].toFixed(2));
}

async function run() {
  const args = process.argv.slice(2);
  let dir = '';
  let taskCount = 10000;
  let messageCount = 100000;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tasks' && args[i + 1]) {
      taskCount = parseInt(args[++i], 10);
    } else if (args[i] === '--messages' && args[i + 1]) {
      messageCount = parseInt(args[++i], 10);
    } else if (!dir && !args[i].startsWith('--')) {
      dir = args[i];
    }
  }

  if (!dir) {
    console.error('Usage: tsx scripts/store-bench.ts <emptyDir> [--tasks N] [--messages M]');
    process.exit(1);
  }

  const targetDir = resolve(dir);
  mkdirSync(targetDir, { recursive: true, mode: 0o700 });

  const seedStart = Date.now();
  const dbPath = join(targetDir, 'product.sqlite');
  const store = new ProductStore(dbPath);

  // 1. Seed 5 bots
  const bots: BotDefinition[] = [];
  const now = new Date().toISOString();
  for (let b = 1; b <= 5; b++) {
    const botId = `bot-${b}`;
    const bot: BotDefinition = {
      botId,
      ownerId: 'local-owner',
      name: `助手 ${b}`,
      purpose: `职责 ${b}`,
      profileVersion: 1,
      status: 'active',
      pinned: b === 1,
      hidden: false,
      isMain: b === 1,
      color: '#168a83',
      createdAt: now,
      updatedAt: now,
    };
    bots.push(bot);
    store.put('bot', botId, bot);
  }

  // 2. Batch seed tasks in chunked transactions (99% succeeded, 1% queued/running)
  const batchSize = 1000;
  for (let offset = 0; offset < taskCount; offset += batchSize) {
    store.transaction(() => {
      const limit = Math.min(offset + batchSize, taskCount);
      for (let t = offset; t < limit; t++) {
        const taskId = `task-${t}`;
        const bot = bots[t % bots.length];
        const isActive = t % 100 === 0;
        const status = isActive ? (t % 2 === 0 ? 'queued' : 'running') : 'succeeded';
        const task: TaskRecord = {
          taskId,
          runId: taskId,
          botId: bot.botId,
          revision: 1,
          prompt: `合成任务 ${t}`,
          botSnapshot: bot,
          history: [],
          status,
          phase: isActive ? '执行中' : '已完成',
          maxRequests: 3,
          delayMs: 1,
          createdAt: now,
          updatedAt: now,
        };
        store.put('task', taskId, task);
      }
    });
  }

  // 3. Batch seed messages in chunked transactions
  for (let offset = 0; offset < messageCount; offset += batchSize) {
    store.transaction(() => {
      const limit = Math.min(offset + batchSize, messageCount);
      for (let m = offset; m < limit; m++) {
        const bot = bots[m % bots.length];
        const taskId = m < taskCount ? `task-${m}` : null;
        store.message(bot.botId, m % 2 === 0 ? 'user' : 'assistant', `合成消息内容 ${m}`, taskId ?? undefined);
      }
    });
  }

  store.close();
  const seedMs = Date.now() - seedStart;

  // 4. Open app & create HTTP server
  const app = await openApplication({ dataDir: targetDir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);

  // 5. Benchmark Dispatcher.tick (200 times)
  const tickTimes: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    app.dispatcher.tick();
    tickTimes.push(performance.now() - t0);
  }

  // 6. Benchmark /api/bots/:id/chat (200 times)
  const chatTimes: number[] = [];
  const testBotId = bots[0].botId;
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    await server.inject({ method: 'GET', url: `/api/bots/${testBotId}/chat` });
    chatTimes.push(performance.now() - t0);
  }

  // 7. Benchmark /api/status (200 times)
  const statusTimes: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    await server.inject({ method: 'GET', url: '/api/status' });
    statusTimes.push(performance.now() - t0);
  }

  // 8. Wait for active tasks to settle, then measure 10-second idle CPU usage
  const settleDeadline = Date.now() + 60000;
  while (app.tasks.active().length > 0 && Date.now() < settleDeadline) {
    await delay(100);
  }

  const cpuStart = process.cpuUsage();
  const hrStart = process.hrtime.bigint();
  await delay(10000);
  const cpuEnd = process.cpuUsage(cpuStart);
  const hrElapsedMicros = Number(process.hrtime.bigint() - hrStart) / 1000;
  const totalCpuMicros = cpuEnd.user + cpuEnd.system;
  const idleCpuPercent = Number(((totalCpuMicros / hrElapsedMicros) * 100).toFixed(2));

  await server.close();
  await app.close();

  const result = {
    seedMs,
    tickP95Ms: percentile(tickTimes, 0.95),
    chatP95Ms: percentile(chatTimes, 0.95),
    statusP95Ms: percentile(statusTimes, 0.95),
    idleCpuPercent,
  };

  console.log(JSON.stringify(result, null, 2));
}

void run();
