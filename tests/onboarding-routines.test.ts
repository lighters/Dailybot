import { mkdtemp, rm } from 'node:fs/promises';
import { connect as connectTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Provider } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { MailPollResult } from '../src/connectors/framework/contract.js';
import type { ConnectorService } from '../src/connectors/framework/service.js';
import { imapPlugin } from '../src/connectors/plugins/imap/index.js';
import {
  MODEL_NOT_CONNECTED_CODE,
  MODEL_NOT_CONNECTED_MESSAGE,
  MODEL_UNAVAILABLE_CODE,
  ModelAdmissionError,
} from '../src/contracts/model-availability.js';
import { MAIL_TRIGGER_SOURCE } from '../src/routines/mail-trigger.js';
import { MAIL_CURSOR, MAIL_EVENT, MailTriggerService, type MailCursorRecord } from '../src/routines/triggers.js';
import { FakeMailServer, PASSWORD, USER, type FakeMessage } from './fixtures/imap/fake-mail-server.js';
import { LIST_LINES } from './fixtures/imap/messages.js';
import { triggerMail } from './fixtures/imap/trigger-mail.js';

const WAIT_MS = 10_000;
const CONTEXT_WINDOW = 128_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let dir: string;
let app: Application | undefined;
let mailServer: FakeMailServer | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-onboarding-routines-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await mailServer?.close();
  mailServer = undefined;
  await rm(dir, { recursive: true, force: true });
});

function syntheticProvider(id = 'synthetic-live', modelId = 'live-1') {
  const handle = fauxProvider({
    provider: id,
    models: [
      {
        id: modelId,
        reasoning: false,
        contextWindow: CONTEXT_WINDOW,
        cost: { ...ZERO_COST, input: 1, output: 1 },
      },
    ],
  });
  const provider: Provider = {
    ...handle.provider,
    auth: {
      apiKey: {
        name: 'API Key',
        login: async () => ({ type: 'api_key', key: 'synthetic-token' }),
        resolve: async ({ credential }) => (
          credential?.type === 'api_key'
            ? { auth: { apiKey: credential.key }, source: 'stored credential' }
            : undefined
        ),
      },
    },
  };
  return { handle, provider };
}

test('due scheduled routines wait without pausing or advancing, then run one coalesced task on connect', async () => {
  const { handle, provider } = syntheticProvider();
  handle.appendResponses([
    fauxAssistantMessage(fauxText('补执行一次合并汇总')),
    fauxAssistantMessage(fauxText('手动执行一次完成')),
  ]);
  app = await openApplication({
    dataDir: join(dir, 'sched'),
    delayMs: 1,
    testProviders: [provider],
  });
  const main = app.bots.list().find(bot => bot.isMain)!;

  // Routine creation remains available when unconfigured.
  const created = app.workspace.createRoutine(main.botId, {
    name: '每小时进度检查',
    prompt: '汇总待办并检查进展',
    intervalMinutes: 60,
    requestId: 'create-sched-1',
  });
  const routineOf = (id: string) => app!.workspace.details(main.botId).routines.find(r => r.id === id)!;
  const originalNext = created.nextRunAt!;
  const dueAt = Date.parse(originalNext) + 1000;

  // Manual run throws 409 ModelAdmissionError with zero side effects.
  expect(() => app!.workspace.runRoutineNow(main.botId, created.id, 'manual-unconf-1')).toThrowError(ModelAdmissionError);
  try {
    app.workspace.runRoutineNow(main.botId, created.id, 'manual-unconf-1');
  } catch (err) {
    expect(err).toBeInstanceOf(ModelAdmissionError);
    expect((err as ModelAdmissionError).code).toBe(MODEL_NOT_CONNECTED_CODE);
  }
  expect(app.tasks.list()).toHaveLength(0);

  // Overdue ticks across several intervals must keep paused=false, same revision, same nextRunAt, 0 tasks, 0 calls.
  app.workspace.tick(dueAt);
  app.workspace.tick(dueAt + 3 * 3_600_000);
  const waiting = routineOf(created.id);
  expect(waiting.paused).toBe(false);
  expect(waiting.revision).toBe(created.revision);
  expect(waiting.nextRunAt).toBe(originalNext);
  expect(waiting.lastError).toBe(MODEL_NOT_CONNECTED_MESSAGE);
  expect(app.tasks.list()).toHaveLength(0);
  expect(app.metrics().modelRequests).toBe(0);

  // Configured outage (needsReauth) updates wait lastError to unavailable reason without pausing.
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  app.models.health.markNeedsReauth('synthetic-live', new Date());
  app.workspace.tick(dueAt + 4 * 3_600_000);
  const waitingOutage = routineOf(created.id);
  expect(waitingOutage.paused).toBe(false);
  expect(waitingOutage.revision).toBe(created.revision);
  expect(waitingOutage.nextRunAt).toBe(originalNext);
  expect(waitingOutage.lastError).toContain('重新连接');
  expect(app.tasks.list()).toHaveLength(0);

  expect(() => app!.workspace.runRoutineNow(main.botId, created.id, 'manual-unavail-1')).toThrowError(ModelAdmissionError);
  try {
    app.workspace.runRoutineNow(main.botId, created.id, 'manual-unavail-1');
  } catch (err) {
    expect((err as ModelAdmissionError).code).toBe(MODEL_UNAVAILABLE_CODE);
  }

  // Reconnect/clear health -> single coalesced execution (not 4 catch-up tasks), clears lastError, advances nextRunAt.
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  const reconnectTime = dueAt + 4 * 3_600_000;
  app.workspace.tick(reconnectTime);

  const allTasks = app.tasks.list();
  expect(allTasks).toHaveLength(1);
  await app.waitForTask(allTasks[0].taskId, WAIT_MS);
  const afterRun = routineOf(created.id);
  expect(afterRun.paused).toBe(false);
  expect(afterRun.lastError).toBeUndefined();
  expect(Date.parse(afterRun.nextRunAt!)).toBeGreaterThan(reconnectTime);

  // Previously refused manual requestId now succeeds.
  const manualTask = app.workspace.runRoutineNow(main.botId, created.id, 'manual-unconf-1');
  await app.waitForTask(manualTask.taskId, WAIT_MS);
  expect(app.tasks.get(manualTask.taskId).status).toBe('succeeded');
});

test('mail-triggered routines wait without pausing or consuming cursor/events, then process waiting mails on connect', async () => {
  const { handle, provider } = syntheticProvider();
  handle.appendResponses([fauxAssistantMessage(fauxText('已整理新邮件摘要'))]);
  app = await openApplication({
    dataDir: join(dir, 'mail'),
    delayMs: 1,
    testProviders: [provider],
  });
  const main = app.bots.list().find(bot => bot.isMain)!;

  let pollCalls = 0;
  let midPollDisconnect = false;
  const pollResult: MailPollResult = {
    matchedUids: [101],
    mails: [
      {
        uid: 101,
        from: 'boss@example.com',
        to: 'me@example.com',
        subject: '项目更新',
        date: '2026-11-14T10:00:00Z',
        body: '请整理附件数据',
        truncated: false,
      },
    ],
    cursor: { uidValidity: 1, uidNext: 102 },
    reset: false,
    unscanned: 0,
  };

  const fakeConnectors = {
    installed: (id: string) => (id === MAIL_TRIGGER_SOURCE ? { status: 'connected' } : undefined),
    grantedNow: () => true,
    mailSession: async (
      _source: string,
      fn: (mail: { poll: () => Promise<MailPollResult>; recent: () => Promise<MailPollResult['mails']> },
        imap: unknown,
        account: string) => Promise<unknown>
    ) => {
      if (midPollDisconnect) {
        await app!.models.disconnect('synthetic-live');
        midPollDisconnect = false;
      }
      const mailApi = {
        poll: async () => {
          pollCalls += 1;
          return pollResult;
        },
        recent: async () => pollResult.mails,
      };
      const result = await fn(mailApi, {}, 'imap-user@example.com');
      return { account: 'imap-user@example.com', result };
    },
  };

  const created = app.workspace.createRoutine(main.botId, {
    name: '新邮件自动整理',
    prompt: '整理收件箱会议邮件',
    trigger: { source: MAIL_TRIGGER_SOURCE, mailbox: 'INBOX', from: 'boss@example.com' },
    requestId: 'create-mail-routine-1',
  });
  const routineOf = (id: string) => app!.workspace.details(main.botId).routines.find(r => r.id === id)!;

  const mailService = new MailTriggerService(
    app.store,
    app.tasks,
    fakeConnectors as unknown as ConnectorService,
    () => false,
    {},
    () => app!.models.availability()
  );

  // dryRun remains usable even while unconfigured.
  const preview = await mailService.dryRun(created);
  expect(preview.checked).toBe(1);

  // 1. Poll while unconfigured -> waits cleanly, does not poll IMAP, does not pause, does not advance cursor.
  await mailService.poll(created.id);
  expect(pollCalls).toBe(0);
  const waitUnconf = routineOf(created.id);
  expect(waitUnconf.paused).toBe(false);
  expect(waitUnconf.revision).toBe(created.revision);
  expect(waitUnconf.lastError).toBe(MODEL_NOT_CONNECTED_MESSAGE);
  expect(app.store.get(MAIL_CURSOR, created.id)).toBeUndefined();
  expect(app.store.listByIdPrefix(MAIL_EVENT, `${created.id}:`)).toHaveLength(0);
  expect(app.tasks.list()).toHaveLength(0);

  // 2. Connect then lose model mid-poll before admit() -> refuses admit, cursor and MAIL_EVENT still NOT saved!
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  midPollDisconnect = true;
  await mailService.poll(created.id);
  expect(pollCalls).toBe(1);
  const waitMid = routineOf(created.id);
  expect(waitMid.paused).toBe(false);
  expect(waitMid.revision).toBe(created.revision);
  expect(waitMid.lastError).toBe(MODEL_NOT_CONNECTED_MESSAGE);
  expect(app.store.get(MAIL_CURSOR, created.id)).toBeUndefined();
  expect(app.store.listByIdPrefix(MAIL_EVENT, `${created.id}:`)).toHaveLength(0);
  expect(app.tasks.list()).toHaveLength(0);

  // 3. Connect again -> single poll consumes mail once, updates cursor/event, clears lastError, completes live task.
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  const admitted = await mailService.poll(created.id);
  expect(admitted).toBeDefined();
  await app.waitForTask(admitted!.taskId, WAIT_MS);
  expect(app.tasks.get(admitted!.taskId).status).toBe('succeeded');
  expect(app.store.get(MAIL_CURSOR, created.id)).toBeDefined();
  expect(app.store.listByIdPrefix(MAIL_EVENT, `${created.id}:`)).toHaveLength(1);
  expect(routineOf(created.id).lastError).toBeUndefined();
});

test('mid-poll disconnect preserves initial, zero-match and reset mail cursors until reconnect', async () => {
  const { handle, provider } = syntheticProvider();
  handle.appendResponses([
    fauxAssistantMessage(fauxText('重连后第一封匹配邮件已处理')),
    fauxAssistantMessage(fauxText('重置重连后匹配邮件已处理')),
  ]);

  const inbox: FakeMessage[] = [];
  mailServer = new FakeMailServer({ INBOX: inbox }, LIST_LINES);
  const port = await mailServer.listen();

  let onDuringPoll: (() => Promise<void>) | undefined;
  const controllableImap = {
    ...imapPlugin,
    mail: {
      ...imapPlugin.mail!,
      poll: async (imap: Parameters<NonNullable<typeof imapPlugin.mail>['poll']>[0],
        options: Parameters<NonNullable<typeof imapPlugin.mail>['poll']>[1]) => {
        const result = await imapPlugin.mail!.poll(imap, options);
        if (onDuringPoll) {
          const hook = onDuringPoll;
          onDuringPoll = undefined;
          await hook();
        }
        return result;
      },
    },
  };

  app = await openApplication({
    dataDir: join(dir, 'real-mail'),
    delayMs: 1,
    testProviders: [provider],
    connectorPlugins: [controllableImap],
    connectorSocket: ({ host, port: to }) => connectTcp(to, host),
  });
  await app.connectors.install('imap', {
    host: '127.0.0.1',
    port: String(port),
    user: USER,
    password: PASSWORD,
  });
  const main = app.bots.list().find(bot => bot.isMain)!;
  await app.connectors.setGrant(main.botId, 'imap', ['INBOX']);
  const routine = app.workspace.createRoutine(main.botId, {
    name: '真实邮箱监听',
    prompt: '汇总 boss 发来的项目邮件',
    trigger: { source: MAIL_TRIGGER_SOURCE, mailbox: 'INBOX', from: 'boss@example.com' },
    requestId: 'create-real-mail-routine',
  });

  const routineOf = () => app!.workspace.details(main.botId).routines.find(r => r.id === routine.id)!;
  const cursorOf = () => app!.store.get<MailCursorRecord>(MAIL_CURSOR, routine.id);
  const realMailTriggers = app.workspace.mailTriggers!;

  // 1. Initial baseline poll (no prior cursor, 0 matches) + mid-poll disconnect -> must NOT save initial cursor or clear waiting reason.
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  onDuringPoll = async () => {
    await app!.models.disconnect('synthetic-live');
  };
  await realMailTriggers.poll(routine.id);
  expect(cursorOf()).toBeUndefined();
  expect(routineOf().paused).toBe(false);
  expect(routineOf().revision).toBe(routine.revision);
  expect(routineOf().lastError).toBe(MODEL_NOT_CONNECTED_MESSAGE);

  // Reconnect -> initial baseline poll saves initial cursor (uidValidity=1, uidNext=1) and clears lastError.
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  await realMailTriggers.poll(routine.id);
  expect(cursorOf()).toMatchObject({ uidValidity: 1, uidNext: 1 });
  expect(routineOf().lastError).toBeUndefined();

  // 2. Non-matching mail arrives (uid=1, 0 matches) + mid-poll disconnect -> cursor uidNext stays 1, lastError set.
  inbox.push(triggerMail(1, {
    from: 'other@example.com',
    to: 'me@example.com',
    subject: '无关通知',
    body: '无需处理',
  }));
  onDuringPoll = async () => {
    await app!.models.disconnect('synthetic-live');
  };
  await realMailTriggers.poll(routine.id);
  expect(cursorOf()).toMatchObject({ uidValidity: 1, uidNext: 1 });
  expect(routineOf().paused).toBe(false);
  expect(routineOf().revision).toBe(routine.revision);
  expect(routineOf().lastError).toBe(MODEL_NOT_CONNECTED_MESSAGE);

  // Reconnect -> zero-match poll advances cursor to uidNext=2 and clears lastError.
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  await realMailTriggers.poll(routine.id);
  expect(cursorOf()).toMatchObject({ uidValidity: 1, uidNext: 2 });
  expect(routineOf().lastError).toBeUndefined();

  // Deliver one matching mail so a MAIL_EVENT is recorded under uidValidity=1.
  inbox.push(triggerMail(2, {
    from: 'boss@example.com',
    to: 'me@example.com',
    subject: '周报同步',
    body: '请整理本周进展',
  }));
  const firstAdmitted = await realMailTriggers.poll(routine.id);
  expect(firstAdmitted).toBeDefined();
  await app.waitForTask(firstAdmitted!.taskId, WAIT_MS);
  expect(cursorOf()).toMatchObject({ uidValidity: 1, uidNext: 3 });
  expect(app.store.listByIdPrefix(MAIL_EVENT, `${routine.id}:`)).toHaveLength(1);

  // A folder reset during disconnect must not consume its cursor or prune previously recorded mail events.
  inbox.length = 0;
  mailServer.uidValidity = 2;
  onDuringPoll = async () => {
    await app!.models.disconnect('synthetic-live');
  };
  await realMailTriggers.poll(routine.id);
  expect(cursorOf()?.uidValidity).toBe(1);
  expect(cursorOf()?.resetAt).toBeUndefined();
  expect(app.store.listByIdPrefix(MAIL_EVENT, `${routine.id}:`)).toHaveLength(1);
  expect(routineOf().paused).toBe(false);
  expect(routineOf().revision).toBe(routine.revision);
  expect(routineOf().lastError).toBe(MODEL_NOT_CONNECTED_MESSAGE);

  // Reconnect -> reset is recorded, stale MAIL_EVENT pruned, lastError cleared, and new matching mail triggers once.
  await app.models.saveApiKey('synthetic-live', 'synthetic-token');
  await realMailTriggers.poll(routine.id);
  expect(cursorOf()?.uidValidity).toBe(2);
  expect(cursorOf()?.resetAt).toBeTruthy();
  expect(app.store.listByIdPrefix(MAIL_EVENT, `${routine.id}:`)).toHaveLength(0);
  expect(routineOf().lastError).toBeUndefined();

  inbox.push(triggerMail(1, {
    from: 'boss@example.com',
    to: 'me@example.com',
    subject: '重建后邮件',
    body: '重建后的新邮件',
  }));
  const secondAdmitted = await realMailTriggers.poll(routine.id);
  expect(secondAdmitted).toBeDefined();
  await app.waitForTask(secondAdmitted!.taskId, WAIT_MS);
  expect(app.tasks.get(secondAdmitted!.taskId).status).toBe('succeeded');
});
