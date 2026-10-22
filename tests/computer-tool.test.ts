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

  app = await openApplication({ dataDir: join(dir, 'offline'), delayMs: 1, computerShell: '/bin/sh', computerHome: dir });
  const offline = await send(app, mainBot(app).botId, '运行一下');
  expect(app.computer.commands.listForTask(offline.taskId)).toEqual([]);
  const steps = app.tasks.steps(offline.taskId).map(step => step.toolName);
  expect(steps).not.toContain('run_command');
});
