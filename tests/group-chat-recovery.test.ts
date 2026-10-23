import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

// Design 8.3: a worker host is stopped at each kill point and SIGKILLed; a second host recovers the same directory.
type Point = 'K1' | 'K2' | 'K3' | 'K4' | 'K5';
type Boundary = { event: 'boundary'; point: Point; parentTaskId: string; groupId: string; childTaskIds: string[] };
type Evidence = {
  event: 'recovered';
  resentTaskId: string;
  parent: TaskRecord;
  children: TaskRecord[];
  calls: { run_id: string; status: string }[];
  outbox: { run_id: string; state: string }[];
  messages: { taskId?: string; role: string }[];
  memberChats: number[];
  groupTasks: number;
  pendingFiles: number;
};

function worker(args: string[]) {
  return fork(fileURLToPath(new URL('../scripts/group-chat-worker.ts', import.meta.url)), args, {
    execPath: process.execPath,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}

function message<T extends Boundary | Evidence>(child: ChildProcess, event: T['event']): Promise<T> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const capture = (data: Buffer) => {
      stderr = (stderr + data).slice(-16000);
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener('message', received);
      child.removeListener('exit', exited);
      child.stderr?.removeListener('data', capture);
    };
    const received = (value: unknown) => {
      if (value && typeof value === 'object' && 'event' in value && value.event === event) {
        cleanup();
        resolve(value as T);
      }
    };
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(new Error(`Worker exited ${code ?? signal} before ${event}: ${stderr}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.stderr?.on('data', capture);
    child.on('message', received);
    child.once('exit', exited);
  });
}

function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => child.once('exit', () => resolve()));
}

async function drill(point: Point): Promise<{ boundary: Boundary; evidence: Evidence }> {
  const dir = await mkdtemp(join(tmpdir(), `dailybot-group-${point}-`));
  const workers: ChildProcess[] = [];
  try {
    const seed = worker(['seed', dir, point]);
    workers.push(seed);
    const boundary = await message<Boundary>(seed, 'boundary');
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');
    const recover = worker(['recover', dir, point, boundary.parentTaskId, boundary.groupId]);
    workers.push(recover);
    return { boundary, evidence: await message<Evidence>(recover, 'recovered') };
  } finally {
    for (const child of workers) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
}

const roles = (evidence: Evidence) => evidence.messages.map(m => {
  if (m.role === 'user') return 'user';
  const index = evidence.children.findIndex(child => child.taskId === m.taskId);
  return index >= 0 ? `member${index + 1}` : 'host';
});
const callsOf = (evidence: Evidence, taskId: string) => evidence.calls.filter(call => call.run_id === taskId);

function completed(evidence: Evidence) {
  expect(evidence.parent.status).toBe('succeeded');
  expect(evidence.children.map(child => child.status)).toEqual(['succeeded', 'succeeded']);
  expect(roles(evidence)).toEqual(['user', 'member1', 'member2', 'host']);
  expect(evidence.memberChats).toEqual([0, 0]);
  expect(evidence.groupTasks).toBe(1);
  expect(evidence.resentTaskId).toBe(evidence.parent.taskId);
  frozenFile(evidence);
}

// The group file was consumed at admission: it is in the frozen snapshot of the message and of every admitted member.
function frozenFile(evidence: Evidence) {
  const files = (task: TaskRecord) => (task.libraryContext ?? []).filter(note => note.attachment).map(note => note.content);
  expect(evidence.pendingFiles).toBe(0);
  expect(files(evidence.parent)).toEqual(['校验码 GA-K-演练附件']);
  for (const child of evidence.children) expect(files(child)).toEqual(files(evidence.parent));
}

test('K1 群消息已提交、主持还没请求：只有一个父任务与一条消息，重发返回同一任务', async () => {
  const { boundary, evidence } = await drill('K1');
  expect(boundary.childTaskIds).toEqual([]);
  completed(evidence);
});

test('K2 第一位已准入、还没回复：第一位只有一个任务、回复只写一次，第二位在它之后', async () => {
  const { boundary, evidence } = await drill('K2');
  expect(boundary.childTaskIds).toHaveLength(1);
  completed(evidence);
  expect(evidence.children[0].taskId).toBe(boundary.childTaskIds[0]);
  expect(evidence.children[1].priorDelegations?.[0]).toMatchObject({ botName: '会议助手', status: 'succeeded' });
});

test('K3 第一位已回复、第二位已准入：第一位不重跑，预留数等于实际请求数', async () => {
  const { boundary, evidence } = await drill('K3');
  expect(evidence.children.map(child => child.taskId)).toEqual(boundary.childTaskIds);
  completed(evidence);
  expect(callsOf(evidence, boundary.childTaskIds[0])).toEqual([{ run_id: boundary.childTaskIds[0], status: 'done' }]);
  expect(evidence.calls.every(call => call.status === 'done')).toBe(true);
  expect(evidence.calls).toHaveLength(4);
});

test('K4 停止意图已保存、执行尚未停下：整个家族保持已取消，没开始的成员不会被准入', async () => {
  const { boundary, evidence } = await drill('K4');
  expect(evidence.parent.status).toBe('cancelled');
  expect(evidence.children.map(child => child.taskId)).toEqual(boundary.childTaskIds);
  expect(evidence.children.every(child => child.status === 'cancelled')).toBe(true);
  expect(evidence.outbox.every(row => row.state === 'settled')).toBe(true);
  // Only the host's hand-off request was made; nothing new after the stop.
  expect(evidence.calls).toHaveLength(1);
  expect(roles(evidence)).toEqual(['user']);
  frozenFile(evidence);
});

test('K5 收尾进行中：收尾只出现一次，成员回复不受影响，中断的那次请求仍计入', async () => {
  const { evidence } = await drill('K5');
  completed(evidence);
  // The closing request had not streamed anything, so the recovered host asked again; the lost one stays counted.
  expect(callsOf(evidence, evidence.parent.taskId).map(call => call.status)).toEqual(['done', 'interrupted', 'done']);
});
