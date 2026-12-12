import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import type { InboxItem, UpcomingPlan } from '../src/contracts/inbox.js';
import { InboxPanel } from '../web/src/InboxPanel';

// R2-10: every plan run lands in one inbox across assistants, newest first, unread until its chat is opened.
const WAIT_MS = 10_000;

let dir: string;
let app: Application | undefined;
let http: FastifyInstance | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-inbox-'));
});

afterEach(async () => {
  await http?.close();
  http = undefined;
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function runPlan(application: Application, bot: BotDefinition, name: string): Promise<TaskRecord> {
  const { routineId } = application.workspace.applyRoutineAction(bot.botId, {
    action: 'create', name, prompt: `${name}：整理今天的进展`, schedule: { kind: 'interval', intervalMinutes: 60 },
  }, `inbox-${name}`);
  const routine = application.store.get<BotRoutine>('bot-routine', routineId!)!;
  application.workspace.tick(Date.parse(routine.nextRunAt!) + 1);
  const taskId = application.store.get<BotRoutine>('bot-routine', routineId!)!.lastTaskId!;
  await application.waitForTask(taskId, WAIT_MS);
  return application.tasks.get(taskId);
}

test('plan runs from every assistant are listed newest first and stay unread until that chat is opened', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  http = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const meeting = app.bots.create({ name: '会议助手', purpose: '纪要' }, 'inbox-bot').bot;
  const first = await runPlan(app, main, '项目晨报');
  const second = await runPlan(app, meeting, '周会纪要');
  await http.inject({ method: 'POST', url: '/api/notifications/test' });

  const inbox = (await http.inject({ method: 'GET', url: '/api/inbox' })).json().items as InboxItem[];
  // The test notification from settings is not a plan result.
  expect(inbox.map(item => item.taskId)).toEqual([second.taskId, first.taskId]);
  expect(inbox[0]).toMatchObject({ botId: meeting.botId, routineName: '周会纪要', status: 'succeeded', unread: true });
  expect(inbox[0].preview.length).toBeGreaterThan(0);

  await http.inject({ method: 'POST', url: `/api/bots/${meeting.botId}/notifications/seen` });
  const after = (await http.inject({ method: 'GET', url: '/api/inbox' })).json().items as InboxItem[];
  expect(after.map(item => [item.routineName, item.unread])).toEqual([['周会纪要', false], ['项目晨报', true]]);
});

test('the inbox panel marks unread runs, names failed ones and explains an empty inbox', () => {
  const item = (fields: Partial<InboxItem>): InboxItem => ({
    taskId: 't', botId: 'b', routineName: '项目晨报', status: 'succeeded', preview: '今天有 2 项变化',
    unread: false, materials: 0, createdAt: '2026-10-20T01:00:00.000Z', ...fields,
  });
  const bots = [{ botId: 'b', name: 'Daily' }];
  const html = renderToStaticMarkup(createElement(InboxPanel, {
    items: [item({ taskId: 't1', unread: true }), item({ taskId: 't2', status: 'failed', preview: '' })],
    upcoming: [],
    bots,
    onOpen() {},
  }));
  expect(html).toContain('计划结果');
  expect(html).toContain('未读');
  expect(html).toContain('Daily · 项目晨报');
  expect(html).toContain('今天有 2 项变化');
  expect(html).toContain('未完成');
  const empty = renderToStaticMarkup(createElement(InboxPanel, { items: [], upcoming: [], bots, onOpen() {} }));
  expect(empty).toContain('还没有计划运行过');
  expect(empty).not.toContain('task-empty');
});

test('a run that ended without a reply shows as not done, as its notification did', async () => {
  const { recordRoutineResult } = await import('../src/notifications/service.js');
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const task = app.tasks.send(main.botId, '整理晨报', 'empty-reply', {
    origin: 'routine',
    routineExecution: { routineId: 'r1', routineName: '项目晨报', scheduledAt: '2026-10-20T01:00:00.000Z', revision: 1 },
  });
  app.store.transaction(() => recordRoutineResult(app!.store, { ...task, status: 'succeeded' }, 'succeeded', '   '));
  app.tasks.patch(task.taskId, { status: 'succeeded' });
  const [item] = app.notifications.inbox();
  expect(item).toMatchObject({ taskId: task.taskId, status: 'failed', preview: '' });
});

test('each inbox entry says how the run started and what materials it had', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const meeting = app.bots.create({ name: '会议助手', purpose: '纪要' }, 'inbox-detail').bot;
  app.workspace.addLibrary(meeting.botId, { title: '会议记录', content: '合成记录', requestId: 'note-1' });
  const scheduled = await runPlan(app, meeting, '周会纪要');
  const routineId = scheduled.routineExecution!.routineId;
  const manual = app.workspace.runRoutineNow(meeting.botId, routineId, 'detail-manual');
  await app.waitForTask(manual.taskId, WAIT_MS);

  const items = app.notifications.inbox();
  expect(items.find(item => item.taskId === manual.taskId)).toMatchObject({ manual: true, materials: 1 });
  expect(items.find(item => item.taskId === scheduled.taskId)).toMatchObject({ materials: 1 });
  expect(items.find(item => item.taskId === scheduled.taskId)?.manual).toBeUndefined();
  const html = renderToStaticMarkup(createElement(InboxPanel, {
    items, upcoming: [], bots: [{ botId: meeting.botId, name: '会议助手' }], onOpen() {},
  }));
  expect(html).toContain('手动 · 1 篇资料');
  expect(html).toContain('定时 · 1 篇资料');
});

test('计划结果先列出接下来要跑的计划：跨助手按时间排，最多 3 个，不含已暂停的', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  http = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const meeting = app.bots.create({ name: '会议助手', purpose: '纪要' }, 'upcoming-bot').bot;
  const plan = (botId: string, name: string, minutes: number) => app!.workspace.createRoutine(botId, {
    name, prompt: `${name}：合成`, schedule: { kind: 'interval', intervalMinutes: minutes }, requestId: `up-${name}`,
  });
  plan(main.botId, '每两小时', 120);
  plan(meeting.botId, '每半小时', 30);
  plan(main.botId, '每小时', 60);
  plan(meeting.botId, '每三小时', 180);
  const paused = plan(meeting.botId, '暂停的', 10);
  app.workspace.setRoutine(meeting.botId, paused.id, true);
  // An archived assistant's plans do not run, and must not break the list either.
  const archived = app.bots.create({ name: '旧助手', purpose: '归档' }, 'upcoming-archived').bot;
  plan(archived.botId, '归档的', 5);
  app.bots.finishArchive(archived.botId);

  const body = (await http.inject({ method: 'GET', url: '/api/inbox' })).json() as { upcoming: UpcomingPlan[] };
  expect(body.upcoming.map(item => item.routineName)).toEqual(['每半小时', '每小时', '每两小时']);
  expect(body.upcoming[0]).toMatchObject({ botId: meeting.botId });

  const html = renderToStaticMarkup(createElement(InboxPanel, {
    items: [], upcoming: body.upcoming, bots: [{ botId: meeting.botId, name: '会议助手' }, { botId: main.botId, name: 'Daily' }],
    onOpen() {},
  }));
  expect(html).toContain('接下来');
  expect(html).toContain('会议助手 · 每半小时');
  // A run already due (the Mac slept, or today's budget ran out) is waiting to run, not scheduled for the past.
  const due = renderToStaticMarkup(createElement(InboxPanel, {
    items: [], upcoming: [{ ...body.upcoming[0]!, at: '2020-01-01T00:00:00.000Z' }], bots: [], onOpen() {},
  }));
  expect(due).toContain('已到时间，等待运行');
  const check = renderToStaticMarkup(createElement(InboxPanel, {
    items: [], upcoming: [{ ...body.upcoming[0]!, issueWatch: { number: 'I123' }, at: '2020-01-01T00:00:00.000Z' }],
    bots: [], onOpen() {},
  }));
  expect(check).toContain('核对 #I123');
  expect(check).toContain('等待核对');
  expect(check).not.toContain('等待运行');
  const none = renderToStaticMarkup(createElement(InboxPanel, { items: [], upcoming: [], bots: [], onOpen() {} }));
  expect(none).not.toContain('接下来');
});
