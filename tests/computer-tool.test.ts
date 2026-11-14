import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import { updateComputerSettings } from '../src/computer/settings.js';

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const COMPUTER_RULE = '需要在用户电脑上安装软件、查看文件或运行程序时使用 run_command';

let dir: string;
let app: Application | undefined;
let seq = 0;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'dailybot-computer-tool-')));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-c',
    models: [{ id: 'c1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

function lastToolResultText(context: Context): string {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return '';
  return last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
}

function capture(seen: { tools: string[]; prompt: string }[], text: string): FauxResponseFactory {
  return async context => {
    const system = context.messages.filter(m => m.role === 'system');
    seen.push({
      tools: system.flatMap(m => (m.role === 'system' ? m.toolsAdded ?? [] : [])).map(t => t.name),
      prompt: JSON.stringify(system),
    });
    return fauxAssistantMessage(fauxText(text));
  };
}

function callCommand(command: string): FauxResponseFactory {
  return async () =>
    fauxAssistantMessage(fauxToolCall('run_command', { command, reason: '查看版本' }, { id: `call-${seq++}` }), {
      stopReason: 'toolUse',
    });
}

async function open(handle: FauxProviderHandle): Promise<Application> {
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testProviders: [handle.provider],
    computerShell: '/bin/sh',
    computerHome: dir,
  });
  return app;
}

async function send(application: Application, botId: string, prompt: string): Promise<TaskRecord> {
  const task = application.tasks.send(botId, prompt, `computer-${seq++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

function mainBot(application: Application): BotDefinition {
  return application.bots.list().find(bot => bot.isMain) as BotDefinition;
}

test('main assistant runs a command and sees its output', async () => {
  const handle = fake();
  const results: string[] = [];
  handle.appendResponses([
    callCommand('echo node-v24'),
    async context => {
      results.push(lastToolResultText(context));
      return fauxAssistantMessage(fauxText('你的 node 是 v24'));
    },
  ]);
  const application = await open(handle);
  updateComputerSettings(application.store, { execution: 'always' });
  const task = await send(application, mainBot(application).botId, '我装了哪个 node');

  expect(task.status).toBe('succeeded');
  expect(results[0]).toContain('"output":"node-v24\\n"');
  expect(application.tasks.steps(task.taskId)).toEqual([
    expect.objectContaining({ toolName: 'run_command', label: '运行命令', status: 'succeeded' }),
  ]);
  expect(application.computer.commands.listForTask(task.taskId)).toEqual([
    expect.objectContaining({ status: 'succeeded', decidedBy: 'auto' }),
  ]);
});

test('a non-zero exit marks the step failed', async () => {
  const handle = fake();
  handle.appendResponses([callCommand('exit 2'), async () => fauxAssistantMessage(fauxText('命令失败了'))]);
  const application = await open(handle);
  updateComputerSettings(application.store, { execution: 'always' });
  const task = await send(application, mainBot(application).botId, '运行一下');
  expect(application.tasks.steps(task.taskId)).toEqual([
    expect.objectContaining({ toolName: 'run_command', status: 'failed' }),
  ]);
});

test('ask mode: the task waits and finishes after approval', async () => {
  const handle = fake();
  handle.appendResponses([callCommand('echo ok'), async () => fauxAssistantMessage(fauxText('完成'))]);
  const application = await open(handle);
  const task = application.tasks.send(mainBot(application).botId, '运行一下', `computer-${seq++}`);
  await expect
    .poll(() => application.computer.commands.listForTask(task.taskId)[0]?.status, { timeout: WAIT_MS })
    .toBe('pending_approval');
  expect(application.tasks.get(task.taskId).status).toBe('running');
  application.computer.decide(application.computer.commands.listForTask(task.taskId)[0].id, 'allow_once');
  await application.waitForTask(task.taskId, WAIT_MS);
  expect(application.tasks.get(task.taskId)).toMatchObject({ status: 'succeeded', response: expect.stringContaining('完成') });
});

test('instructions include the computer rule for main and specialist bots', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  handle.appendResponses([capture(seen, '好的'), capture(seen, '好的')]);
  const application = await open(handle);
  const specialist = application.bots.create({ name: 'Peak', purpose: '项目管理' }, 'computer-bot').bot;
  await send(application, mainBot(application).botId, '帮我安装企微 CLI');
  await send(application, specialist.botId, '帮我安装企微 CLI');
  expect(seen).toHaveLength(2);
  for (const call of seen) {
    expect(call.prompt).toContain(COMPUTER_RULE);
    expect(call.tools).toContain('run_command');
  }
});

test('a delegated specialist gets run_command and the computer rule', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  const application = await open(handle);
  const specialist = application.bots.create({ name: '小研', purpose: '研究' }, 'computer-peak').bot;
  handle.appendResponses([
    async () =>
      fauxAssistantMessage(
        fauxToolCall('delegate_to_bot', { delegations: [{ botId: specialist.botId, objective: '看看 node 版本' }] }, { id: 'd1' }),
        { stopReason: 'toolUse' }
      ),
    capture(seen, '子任务完成'),
    async () => fauxAssistantMessage(fauxText('已交给小研')),
  ]);
  await send(application, mainBot(application).botId, '交给小研：看看 node 版本');
  expect(seen[0].tools).toContain('run_command');
  expect(seen[0].prompt).toContain(COMPUTER_RULE);
});

test('reply tasks and offline simulation do not get run_command', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  handle.appendResponses([capture(seen, '已创建计划'), capture(seen, '已补充回复')]);
  const application = await open(handle);
  const source = await send(application, mainBot(application).botId, '每天9点提醒我');
  application.tasks.patch(source.taskId, {
    status: 'failed',
    routineResult: { action: 'create', routineId: 'r1', summary: '已创建每天 09:00 的提醒' },
  });
  const retry = application.tasks.retryReply(source.taskId, 'computer-reply');
  await application.waitForTask(retry.taskId, WAIT_MS);
  expect(seen[1].tools).toEqual([]);
  await application.close();

  app = await openApplication({
    dataDir: join(dir, 'offline'),
    delayMs: 1,
    testSimulation: true,
    computerShell: '/bin/sh',
    computerHome: dir,
  });
  const offline = await send(app, mainBot(app).botId, '运行一下');
  expect(app.computer.commands.listForTask(offline.taskId)).toEqual([]);
  const steps = app.tasks.steps(offline.taskId).map(step => step.toolName);
  expect(steps).not.toContain('run_command');
});

const WEB_OFF_REFUSAL =
  '这个助手已关闭联网，不能用命令访问网络，已拒绝；需要时可在助手详情的能力里开启';
const WEB_OFF_BOUNDARY = '你没有联网能力，也不要用命令行工具访问网络';
const FETCH = 'curl -sS https://www.cac.gov.cn/';

test('web off: a curl to the web is refused at once with a readable reason and no card', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  const results: string[] = [];
  handle.appendResponses([
    async context => {
      seen.push({ tools: [], prompt: JSON.stringify(context.messages.filter(m => m.role === 'system')) });
      return fauxAssistantMessage(
        fauxToolCall('run_command', { command: FETCH, reason: '抓取官方法规网页' }, { id: 'web-off-1' }),
        { stopReason: 'toolUse' }
      );
    },
    async context => {
      results.push(lastToolResultText(context));
      return fauxAssistantMessage(fauxText('我没有联网能力，无法核验网页来源'));
    },
  ]);
  const application = await open(handle);
  const main = mainBot(application);
  application.capabilities.update(main.botId, application.capabilities.get(main.botId).revision, { web: false });
  const task = await send(application, main.botId, '风险部分附网页来源');

  expect(task.status).toBe('succeeded');
  expect(seen[0].prompt).toContain(WEB_OFF_BOUNDARY);
  expect(results[0]).toContain(WEB_OFF_REFUSAL);
  expect(application.computer.commands.listForTask(task.taskId)).toEqual([
    expect.objectContaining({ status: 'denied', decidedBy: 'auto', flagged: WEB_OFF_REFUSAL, command: FETCH }),
  ]);
  expect(application.tasks.steps(task.taskId)).toEqual([
    expect.objectContaining({ toolName: 'run_command', status: 'failed' }),
  ]);
});

test('web off: a curl to the port this host was started on is refused, whatever the port', async () => {
  const handle = fake();
  const own = 'curl -q --noproxy \\* -s http://127.0.0.1:4999/api/bots';
  const results: string[] = [];
  handle.appendResponses([
    async () => fauxAssistantMessage(
      fauxToolCall('run_command', { command: own, reason: '读取助手列表' }, { id: 'own-port-1' }),
      { stopReason: 'toolUse' }
    ),
    async context => {
      results.push(lastToolResultText(context));
      return fauxAssistantMessage(fauxText('联网已关闭'));
    },
  ]);
  app = await openApplication({
    dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider], computerShell: '/bin/sh', computerHome: dir,
    listenPort: 4999,
  });
  updateComputerSettings(app.store, { execution: 'always' });
  const main = mainBot(app);
  app.capabilities.update(main.botId, app.capabilities.get(main.botId).revision, { web: false });
  const task = await send(app, main.botId, '看看有哪些助手');
  expect(results[0]).toContain(WEB_OFF_REFUSAL);
  expect(app.computer.commands.listForTask(task.taskId)).toEqual([
    expect.objectContaining({ status: 'denied', decidedBy: 'auto', command: own }),
  ]);
});

test('web on: the same curl still waits for the confirmation card', async () => {
  const handle = fake();
  handle.appendResponses([callCommand(FETCH), async () => fauxAssistantMessage(fauxText('已取消'))]);
  const application = await open(handle);
  const main = mainBot(application);
  application.capabilities.update(main.botId, application.capabilities.get(main.botId).revision, { web: true });
  const task = application.tasks.send(main.botId, '看看这个网页', `computer-${seq++}`);
  await expect
    .poll(() => application.computer.commands.listForTask(task.taskId)[0]?.status, { timeout: WAIT_MS })
    .toBe('pending_approval');
  application.computer.decide(application.computer.commands.listForTask(task.taskId)[0].id, 'deny');
  await application.waitForTask(task.taskId, WAIT_MS);
  const [row] = application.computer.commands.listForTask(task.taskId);
  expect(row).toMatchObject({ status: 'denied', decidedBy: 'user' });
});

test('web off: a delegated specialist is told the boundary and its curl is refused', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  const results: string[] = [];
  const application = await open(handle);
  updateComputerSettings(application.store, { execution: 'always' });
  const specialist = application.bots.create({ name: '小研', purpose: '研究' }, 'computer-research').bot;
  const revision = application.capabilities.get(specialist.botId).revision;
  application.capabilities.update(specialist.botId, revision, { web: false });
  handle.appendResponses([
    async () =>
      fauxAssistantMessage(
        fauxToolCall(
          'delegate_to_bot',
          {
            delegations: [{ botId: specialist.botId, objective: '风险部分附网页来源' }],
            instruction: '交给小研：风险部分附网页来源',
          },
          { id: 'd-web' }
        ),
        { stopReason: 'toolUse' }
      ),
    async context => {
      seen.push({ tools: [], prompt: JSON.stringify(context.messages.filter(m => m.role === 'system')) });
      return fauxAssistantMessage(
        fauxToolCall('run_command', { command: FETCH, reason: '抓取官方法规网页' }, { id: 'web-off-2' }),
        { stopReason: 'toolUse' }
      );
    },
    async context => {
      results.push(lastToolResultText(context));
      return fauxAssistantMessage(fauxText('无法核验，链接凭记忆给出'));
    },
    async () => fauxAssistantMessage(fauxText('已交给研究')),
  ]);
  await send(application, mainBot(application).botId, '交给小研：风险部分附网页来源');
  expect(seen[0].prompt).toContain('你是 小研');
  expect(seen[0].prompt).toContain(WEB_OFF_BOUNDARY);
  expect(results[0]).toContain(WEB_OFF_REFUSAL);
  const child = application.tasks.list().find(task => task.origin === 'delegation') as TaskRecord;
  expect(application.computer.commands.listForTask(child.taskId)).toEqual([
    expect.objectContaining({ status: 'denied', decidedBy: 'auto', flagged: WEB_OFF_REFUSAL }),
  ]);
});
