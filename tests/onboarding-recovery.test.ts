import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import {
  MODEL_NOT_CONNECTED_CODE,
  type ModelAvailability,
} from '../src/contracts/model-availability.js';
import { DRILL_TEST_TIMEOUT_MS, WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

type BoundaryFile = {
  event: 'boundary';
  taskId: string;
  runId: string;
  conversationId?: string;
  modelRequests?: number;
};

type DoneFile = {
  taskId: string;
  runId: string;
  conversationId?: string;
  response?: string;
  modelRequests: number;
};

type RecoverFile = {
  event: 'recovered';
  task: TaskRecord;
  availability?: ModelAvailability;
  modelRequests?: number;
  liveRequests?: number;
  rejectedCode?: string;
  children?: TaskRecord[];
  childIsLive?: boolean;
  liveCallsBeforeNewChat?: number;
  liveRequestsBeforeNewChat?: number;
  freshLiveTask?: TaskRecord;
  liveCallsAfterNewChat?: number;
};

let dir: string;
const workers: ChildProcess[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-onboarding-recovery-'));
});

afterEach(async () => {
  for (const worker of workers) {
    if (worker.exitCode === null && worker.signalCode === null) {
      worker.kill('SIGKILL');
    }
  }
  await Promise.allSettled(workers.map(waitForExit));
  workers.length = 0;
  await rm(dir, { recursive: true, force: true });
});

function spawnWorker(
  mode: 'seed' | 'recover',
  dataDir: string,
  scenario: string,
  barrierFile: string,
  extraArg = ''
): ChildProcess {
  const scriptPath = fileURLToPath(
    new URL('../scripts/onboarding-recovery-worker.ts', import.meta.url)
  );
  const child = fork(scriptPath, [mode, dataDir, scenario, barrierFile, extraArg], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  workers.push(child);
  return child;
}

async function waitForFile<T>(filePath: string, child: ChildProcess): Promise<T> {
  let stderr = '';
  child.stderr?.on('data', chunk => {
    stderr = (stderr + String(chunk)).slice(-8000);
  });
  const deadline = Date.now() + WORKER_MESSAGE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const raw = await readFile(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Worker exited before writing ${filePath}: ${stderr}`);
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  child.kill('SIGKILL');
  throw new Error(`Timed out waiting for barrier file ${filePath}: ${stderr}`);
}

async function waitForExit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

test('historical saved simulation results remain readable in production without making new requests', async () => {
  const dataDir = join(dir, 'hist');
  const seedDoneFile = join(dir, 'hist-done.json');
  const recoverFile = join(dir, 'hist-recover.json');

  const seed = spawnWorker('seed', dataDir, 'historical-finished', join(dir, 'hist-unused.json'), seedDoneFile);
  const done = await waitForFile<DoneFile>(seedDoneFile, seed);
  const seedExit = await waitForExit(seed);
  expect(seedExit.code).toBe(0);

  const recover = spawnWorker('recover', dataDir, 'historical-finished', recoverFile, done.taskId);
  const recovered = await waitForFile<RecoverFile>(recoverFile, recover);
  const recoverExit = await waitForExit(recover);
  expect(recoverExit.code).toBe(0);

  expect(recovered.availability).toMatchObject({ mode: 'unconfigured', canRun: false });
  expect(recovered.task.taskId).toBe(done.taskId);
  expect(recovered.task.status).toBe('succeeded');
  expect(recovered.task.response).toBe(done.response);
  expect(recovered.modelRequests).toBe(done.modelRequests);
  expect(recovered.liveRequests).toBe(0);
  expect(recovered.rejectedCode).toBe(MODEL_NOT_CONNECTED_CODE);
}, DRILL_TEST_TIMEOUT_MS);

test('SIGKILLed active simulation task resumes under production host with original Task, Run, and Conversation', async () => {
  const dataDir = join(dir, 'active');
  const barrierFile = join(dir, 'active-barrier.json');
  const recoverFile = join(dir, 'active-recover.json');

  const seed = spawnWorker('seed', dataDir, 'active-single', barrierFile);
  const boundary = await waitForFile<BoundaryFile>(barrierFile, seed);
  seed.kill('SIGKILL');
  const killed = await waitForExit(seed);
  expect(killed.signal).toBe('SIGKILL');

  const recover = spawnWorker('recover', dataDir, 'active-single', recoverFile, boundary.taskId);
  const recovered = await waitForFile<RecoverFile>(recoverFile, recover);
  const recoverExit = await waitForExit(recover);
  expect(recoverExit.code).toBe(0);

  expect(recovered.availability).toMatchObject({ mode: 'unconfigured', canRun: false });
  expect(recovered.task.taskId).toBe(boundary.taskId);
  expect(recovered.task.runId).toBe(boundary.runId);
  expect(recovered.task.conversationId).toBe(boundary.conversationId);
  expect(recovered.task.status).toBe('succeeded');
  expect(recovered.task.model?.mode).toBe('simulation');
  expect(recovered.modelRequests).toBe(boundary.modelRequests);
  expect(recovered.liveRequests).toBe(0);
  expect(recovered.rejectedCode).toBe(MODEL_NOT_CONNECTED_CODE);
}, DRILL_TEST_TIMEOUT_MS);

test('SIGKILLed simulation parent recovering after live provider connects keeps specialist children in simulation', async () => {
  const dataDir = join(dir, 'handoff');
  const barrierFile = join(dir, 'handoff-barrier.json');
  const recoverFile = join(dir, 'handoff-recover.json');

  const seed = spawnWorker('seed', dataDir, 'handoff-after-connect', barrierFile);
  const boundary = await waitForFile<BoundaryFile>(barrierFile, seed);
  seed.kill('SIGKILL');
  const killed = await waitForExit(seed);
  expect(killed.signal).toBe('SIGKILL');

  const recover = spawnWorker('recover', dataDir, 'handoff-after-connect', recoverFile, boundary.taskId);
  const recovered = await waitForFile<RecoverFile>(recoverFile, recover);
  const recoverExit = await waitForExit(recover);
  expect(recoverExit.code).toBe(0);

  expect(recovered.task.taskId).toBe(boundary.taskId);
  expect(recovered.task.status).toBe('succeeded');
  expect(recovered.task.model?.mode).toBe('simulation');
  expect(recovered.children?.length).toBeGreaterThanOrEqual(1);
  expect(recovered.children?.every(child => child.status === 'succeeded')).toBe(true);
  expect(recovered.childIsLive).toBe(false);
  expect(recovered.liveCallsBeforeNewChat).toBe(0);
  expect(recovered.liveRequestsBeforeNewChat).toBe(0);

  // Confirm live provider works normally for brand new messages on the same recovered host.
  expect(recovered.freshLiveTask?.status).toBe('succeeded');
  expect(recovered.liveCallsAfterNewChat).toBeGreaterThanOrEqual(1);
}, DRILL_TEST_TIMEOUT_MS);
