// Run from each checkout with the same copy of this script: node --import tsx scripts/idle-scheduler-bench.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BotService } from '../src/bots/service.js';
import { WorkspaceService } from '../src/bots/workspace.js';
import { ProductStore } from '../src/storage/product-store.js';
import { Dispatcher } from '../src/tasks/dispatcher.js';
import { TaskService } from '../src/tasks/service.js';
import type { RuntimePort } from '../src/runtime/port.js';

const WINDOWS = 5;
const IDLE_MS = 30_000;
const SUBMISSIONS = 100;

function percentile(values: number[], p: number) {
  return values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1];
}

// Fresh SQLite databases, real admission/dispatch and a local stub at runtime entry. No user data or providers.
async function measure(submit: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-idle-bench-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  const starts = new Map<string, number>();
  const runtime: RuntimePort = {
    async run(task) {
      if (starts.has(task.taskId)) throw new Error('duplicate admission');
      starts.set(task.taskId, performance.now());
      return { conversationId: task.taskId, status: 'succeeded', response: '完成', error: '' };
    },
    async cancel() {}, async close() {}, async mappingCount() { return 0; },
  };
  const dispatcher = new Dispatcher(tasks, runtime, store, {});
  try {
    if (submit) {
      const { botId } = bots.create({ name: '本机测试', purpose: '离线验证调度' }, 'bench').bot;
      const latencyMs: number[] = [];
      for (let i = 0; i < SUBMISSIONS; i++) {
        // Vary arrival phase against the old 75 ms interval without random seeds or simultaneous requests.
        await delay((i * 37) % 75);
        let committed: number | undefined;
        const unsubscribe = store.onEvent(() => { committed ??= performance.now(); });
        const task = tasks.send(botId, '请完成本机测试', 'submit-' + i);
        unsubscribe();
        // dispatcher.wait() forces a tick. Observe completion passively, with a referenced timeout for this CLI.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const done = await tasks.waitForSettled(task.taskId, controller.signal);
          const started = starts.get(task.taskId);
          if (done.status !== 'succeeded' || committed === undefined || started === undefined || started < committed) {
            throw new Error('unmeasured or failed submission');
          }
          latencyMs.push(started - committed);
        } finally {
          clearTimeout(timer);
        }
      }
      return { submissions: latencyMs.length, p50Ms: percentile(latencyMs, .5), p95Ms: percentile(latencyMs, .95) };
    }
    let activeQueries = 0;
    let routineScans = 0;
    const active = tasks.active.bind(tasks);
    const list = store.list.bind(store);
    tasks.active = () => { activeQueries++; return active(); };
    store.list = <T>(kind: string) => {
      if (kind === 'bot-routine') routineScans++;
      return list<T>(kind);
    };
    const start = performance.now();
    const cpu = process.cpuUsage();
    await delay(IDLE_MS);
    const { user, system } = process.cpuUsage(cpu);
    return { elapsedMs: performance.now() - start, activeQueries, routineScans, cpuMs: (user + system) / 1000 };
  } finally {
    workspace.close();
    await dispatcher.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const windows = [];
for (let i = 0; i < WINDOWS; i++) {
  const window = await measure(false);
  if (window.activeQueries === undefined) throw new Error('missing idle sample');
  windows.push(window);
}
const dispatch = await measure(true);
console.log(JSON.stringify({
  node: process.version, windows, dispatch,
  median: {
    activeQueries: percentile(windows.map(w => w.activeQueries), .5),
    routineScans: percentile(windows.map(w => w.routineScans), .5),
    cpuMs: percentile(windows.map(w => w.cpuMs), .5),
  },
}, null, 2));
