import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { CommandRun } from '../src/computer/commands.js';
import type { PendingItem } from '../src/tasks/pending.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

const WORKER = fileURLToPath(new URL('../scripts/computer-recovery-worker.ts', import.meta.url));

interface BoundaryMessage {
  event: 'boundary';
  row: CommandRun;
  pending: PendingItem[];
}
interface RecoveredMessage {
  event: 'recovered';
  task: TaskRecord;
  rows: CommandRun[];
  pending: PendingItem[];
}

let home: string;
// The drill's command group, killed after the test in case recovery did not stop it.
let orphan: number | undefined;
const children: ChildProcess[] = [];

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'dailybot-computer-recovery-')));
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  if (orphan && alive(orphan)) process.kill(-orphan, 'SIGKILL');
  orphan = undefined;
  await rm(home, { recursive: true, force: true });
});

function spawnWorker(mode: 'seed' | 'recover', execution: 'always' | 'ask'): ChildProcess {
  const child = fork(WORKER, [mode, home, execution], {
    execArgv: ['--import', 'tsx'],
    // A Chinese locale localizes `ps` output; recovery must still recognise its own orphan.
    env: { ...process.env, LC_ALL: 'zh_CN.UTF-8' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  children.push(child);
  return child;
}

function nextMessage<T extends { event: string }>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => reject(new Error(`worker timeout waiting for ${event}: ${stderr}`)), WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', (message: T) => {
      if (message.event !== event) return;
      clearTimeout(timer);
      resolve(message);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(`worker exited before ${event}: ${stderr}`));
    });
  });
}

async function kill(child: ChildProcess) {
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  child.kill('SIGKILL');
  await exited;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test(
  'SIGKILL during a running command records outcome_unknown and stops the orphan',
  async () => {
    const seed = spawnWorker('seed', 'always');
    const { row } = await nextMessage<BoundaryMessage>(seed, 'boundary');
    await kill(seed);
    expect(row.pid).toBeGreaterThan(0);
    expect(alive(row.pid!)).toBe(true);

    const recovered = await nextMessage<RecoveredMessage>(spawnWorker('recover', 'always'), 'recovered');
    expect(recovered.rows).toEqual([expect.objectContaining({ id: row.id, status: 'outcome_unknown' })]);
    expect(recovered.task.status).toBe('succeeded');
    orphan = row.pid;
    // The command sleeps far longer than recovery takes, so the orphan dying here means recovery stopped it.
    await expect.poll(() => alive(row.pid!), { timeout: 3_000 }).toBe(false);
  }
);

test(
  'SIGKILL while awaiting approval expires the card',
  async () => {
    const seed = spawnWorker('seed', 'ask');
    const { row, pending: boundaryPending } = await nextMessage<BoundaryMessage>(seed, 'boundary');
    await kill(seed);
    const recovered = await nextMessage<RecoveredMessage>(spawnWorker('recover', 'ask'), 'recovered');
    expect(recovered.rows).toEqual([expect.objectContaining({ id: row.id, status: 'expired' })]);
    expect(recovered.task.status).toBe('succeeded');
    // 待处理 (R4-07) reads the same rows, so the expired card is not left behind there either.
    expect(boundaryPending).toEqual([expect.objectContaining({ kind: 'command', id: row.id })]);
    expect(recovered.pending).toEqual([]);
  }
);
