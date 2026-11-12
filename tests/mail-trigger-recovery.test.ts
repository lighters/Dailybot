import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { MAIL_CURSOR, MAIL_EVENT, type MailCursorRecord } from '../src/routines/triggers.js';
import { ProductStore } from '../src/storage/product-store.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';
import { FakeMailServer, PASSWORD, USER, type FakeMessage } from './fixtures/imap/fake-mail-server.js';
import { LIST_LINES } from './fixtures/imap/messages.js';
import { triggerMail } from './fixtures/imap/trigger-mail.js';

interface WorkerMessage {
  event: string;
  routineId?: string;
  runs?: TaskRecord[];
  events?: unknown[];
  cursor?: MailCursorRecord;
  replies?: number[];
  expectedAssignment?: { goalId: string; revision: number };
}

let dir: string;
let server: FakeMailServer;
let inbox: FakeMessage[];
let port: number;
const children: ChildProcess[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-mail-recovery-'));
  inbox = [];
  server = new FakeMailServer({ INBOX: inbox }, LIST_LINES);
  port = await server.listen();
});

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await stopped(child);
    }
  }
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

function worker(mode: string, stage: string): ChildProcess {
  const script = fileURLToPath(new URL('../scripts/mail-trigger-recovery-worker.ts', import.meta.url));
  const child = fork(script, [mode, join(dir, 'app'), stage, String(port), USER, PASSWORD], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  children.push(child);
  return child;
}

function message(child: ChildProcess, event: string): Promise<WorkerMessage> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let received = false;
    child.stderr?.on('data', data => { stderr += data; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Mail recovery timeout waiting for ${event}: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', (m: WorkerMessage) => {
      if (m.event !== event) return;
      received = true;
      clearTimeout(timer);
      resolve(m);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (!received) reject(new Error(`Worker exited ${code ?? signal} before ${event}: ${stderr}`));
    });
  });
}

async function stopped(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => child.once('exit', () => resolve()));
}

function arrive() {
  for (const uid of [1, 2]) {
    inbox.push(triggerMail(uid, { from: 'wang@example.com', to: 'me+minutes@example.com', subject: `纪要 ${uid}`, body: '周四例会' }));
  }
}

for (const stage of ['afterMailPoll', 'afterMailAdmission']) {
  test(`SIGKILL at ${stage} leaves exactly one run for the same mail after restart`, async () => {
    const seed = worker('seed', stage);
    const seeded = await message(seed, 'seeded');
    arrive();
    seed.send('poll');
    await message(seed, 'boundary');
    seed.kill('SIGKILL');
    await stopped(seed);
    expect(seed.signalCode).toBe('SIGKILL');

    // What the killed host left: nothing from the poll, or the run, its mail ids and the cursor together.
    const product = new ProductStore(join(dir, 'app', 'product.sqlite'));
    try {
      const runs = product.list<TaskRecord>('task').filter(task => task.origin === 'routine');
      const cursor = product.get<MailCursorRecord>(MAIL_CURSOR, seeded.routineId!)!;
      const events = product.list(MAIL_EVENT);
      if (stage === 'afterMailPoll') {
        expect([runs.length, events.length, cursor.uidNext]).toEqual([0, 0, 1]);
      } else {
        expect([runs.length, events.length, cursor.uidNext]).toEqual([1, 2, 3]);
      }
    } finally {
      product.close();
    }

    const recover = worker('recover', stage);
    const result = await message(recover, 'recovered');
    await stopped(recover);
    expect(result.runs).toHaveLength(1);
    expect(result.runs![0].status).toBe('succeeded');
    expect(result.runs![0].goalAssignment).toEqual(result.expectedAssignment);
    expect(result.runs![0].mailSnapshot?.mails.map(mail => mail.subject)).toEqual(['纪要 1', '纪要 2']);
    expect(result.events).toHaveLength(2);
    expect(result.cursor?.uidNext).toBe(3);
    expect(result.replies).toEqual([1]);

    const again = worker('recover', stage);
    const repeated = await message(again, 'recovered');
    await stopped(again);
    expect(repeated.runs!.map(run => run.taskId)).toEqual(result.runs!.map(run => run.taskId));
    expect(repeated.replies).toEqual([1]);
    expect(repeated.runs![0].goalAssignment).toEqual(result.expectedAssignment);
  });
}
