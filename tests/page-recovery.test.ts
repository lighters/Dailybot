import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import type { PageDetail } from '../src/contracts/pages.js';
import { DRILL_TEST_TIMEOUT_MS, WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

const WORKER = fileURLToPath(new URL('../scripts/page-recovery-worker.ts', import.meta.url));
type Scenario = 'success' | 'failure' | 'cancel';
interface Evidence {
  event: 'boundary' | 'cancelled' | 'recovered';
  task: TaskRecord;
  page: PageDetail;
  pages: Deliverable[];
  calls: number;
  liveCalls: number;
  mappings: number;
  tasks: string[];
  replies: number;
}
let dir: string;
let app: Application | undefined;
const children: ChildProcess[] = [];
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'dailybot-page-recovery-')); });
afterEach(async () => {
  await Promise.all(children.splice(0).map(async child => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }));
  await app?.close();
  app = undefined;
  // This path is exclusively the directory returned by this test's mkdtemp, never a user data directory.
  await rm(dir, { recursive: true, force: true });
});

function spawnWorker(mode: 'seed' | 'recover', scenario: Scenario | 'recall', taskId = '') {
  const child = fork(WORKER, [mode, dir, scenario, taskId], {
    execPath: process.execPath,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  children.push(child);
  return child;
}

function message(child: ChildProcess, event: Evidence['event']): Promise<Evidence> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', received);
      child.off('exit', exited);
      child.stderr?.off('data', log);
    };
    const log = (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8000); };
    const received = (value: Evidence) => {
      if (value?.event !== event) return;
      cleanup();
      resolve(value);
    };
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(new Error(`Page worker exited ${code}/${signal} before ${event}: ${stderr}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Page worker timed out waiting for ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.stderr?.on('data', log);
    child.on('message', received);
    child.once('exit', exited);
  });
}

async function recover(scenario: Scenario | 'recall', taskId: string) {
  const worker = spawnWorker('recover', scenario, taskId);
  const exited = once(worker, 'exit');
  const result = await message(worker, 'recovered');
  expect(await exited).toEqual([0, null]);
  return result;
}

function unchangedPage(before: Evidence, after: Evidence) {
  expect(after.task).toMatchObject({
    taskId: before.task.taskId,
    runId: before.task.runId,
    conversationId: before.task.conversationId,
  });
  expect(after.tasks).toEqual([before.task.taskId]);
  expect(after.mappings).toBe(1);
  expect(after.liveCalls).toBe(0);
  expect(after.pages).toEqual([before.page.deliverable]);
  expect(after.page).toEqual(before.page);
  expect(after.page.versions).toHaveLength(1);
  expect(after.page.deliverable.rootId).toBe(before.page.deliverable.rootId);
  expect(after.page.simulated).toBe(true);
  expect(after.page.content.trim()).not.toBe('');
}

test('SIGKILL after source recall preserves reader redaction and cancellation before dispatcher restart', async () => {
  const seed = spawnWorker('seed', 'recall');
  const boundary = await message(seed, 'boundary');
  expect(boundary.task).toMatchObject({ status: 'cancelled', cancellationPending: true });
  expect(boundary.task.pageReference?.content).toBe('');
  const exited = once(seed, 'exit');
  seed.kill('SIGKILL');
  expect(await exited).toEqual([null, 'SIGKILL']);
  const restored = await recover('recall', boundary.task.taskId);
  expect(restored.task.taskId).toBe(boundary.task.taskId);
  expect(restored.task).toMatchObject({ status: 'cancelled', cancellationPending: false });
  expect(restored.task.pageReference?.content).toBe('');
  expect(restored.calls).toBe(boundary.calls);
  expect(restored.liveCalls).toBe(0);
}, DRILL_TEST_TIMEOUT_MS);

// Synthetic Faux responses, but real Pi tool execution, immutable Page storage and OS process death.
test.each<Scenario>(['success', 'failure', 'cancel'])(
  'real SIGKILL after Page commit before Pi tool receipt: %s preserves the original Page and task',
  async scenario => {
    const seed = spawnWorker('seed', scenario);
    const boundary = await message(seed, 'boundary');
    expect(boundary.task.conversationId).toBeTruthy();
    expect(boundary.task.status).toBe('running');
    expect(boundary.calls).toBe(1);
    let killedAt = boundary;
    if (scenario === 'cancel') {
      const cancelled = message(seed, 'cancelled');
      seed.send('cancel');
      killedAt = await cancelled;
      expect(killedAt.task).toMatchObject({ status: 'cancelled', cancellationPending: true });
    }
    const exited = once(seed, 'exit');
    seed.kill('SIGKILL');
    expect(await exited).toEqual([null, 'SIGKILL']);

    const first = await recover(scenario, boundary.task.taskId);
    unchangedPage(boundary, first);
    expect(first.task.status).toBe(scenario === 'success' ? 'succeeded' : scenario === 'failure' ? 'failed' : 'cancelled');
    if (scenario === 'success') {
      // Pi may need exactly one next model turn after replaying the committed tool; the first call must not repeat.
      expect(first.calls).toBe(boundary.calls + 1);
      expect(first.replies).toBe(1);
    } else {
      expect(first.calls).toBe(killedAt.calls);
    }
    if (scenario === 'cancel') {
      expect(first.task.cancellationPending).toBe(false);
      expect(first.task.response).toBeUndefined();
      expect(first.replies).toBe(0);
    }
    const second = await recover(scenario, boundary.task.taskId);
    unchangedPage(boundary, second);
    expect(second.calls).toBe(first.calls);
    expect(second.task).toEqual(first.task);
    expect(second.replies).toBe(first.replies);

    if (scenario === 'failure') {
      app = await openApplication({ dataDir: dir, delayMs: 1, maxRequests: 1, testSimulation: true });
      const server = await createHttpServer(app);
      try {
        const id = encodeURIComponent(boundary.page.deliverable.id);
        const read = await server.inject({ method: 'GET', url: `/api/pages/${id}` });
        expect(read.statusCode).toBe(200);
        expect(read.json<PageDetail>().content).toBe(boundary.page.content);
        const exported = await server.inject({ method: 'GET', url: `/api/pages/${id}/download?format=md` });
        expect(exported.statusCode).toBe(200);
        expect(exported.body).toContain(boundary.page.content);
        expect(exported.headers['content-disposition']).toContain('attachment');
        expect(app.store.calls(boundary.task.runId)).toBe(first.calls);
      } finally {
        await server.close();
      }
    }
  },
  DRILL_TEST_TIMEOUT_MS,
);
