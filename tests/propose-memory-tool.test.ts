import { mkdtemp, rm } from 'node:fs/promises';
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
import type { WeatherFetch } from '../src/connectors/weather.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const CITY = '我常在上海，查天气默认用上海';
const USE_MEMORY = '用 memoryContext 中的城市直接查询';

const weatherFetch: WeatherFetch = async url => {
  const body = new URL(url).hostname.startsWith('geocoding')
    ? { results: [{ name: '上海', admin1: '上海市', country: '中国', latitude: 31.22, longitude: 121.46 }] }
    : {
        daily: {
          time: ['2026-10-19', '2026-10-20'],
          weather_code: [3, 61],
          temperature_2m_max: [25.6, 29.9],
          temperature_2m_min: [20.9, 21.6],
          precipitation_probability_max: [40, 84],
          wind_speed_10m_max: [12, 18],
        },
      };
  return new Response(JSON.stringify(body));
};

type Seen = { tools: string[]; prompt: string; input: string };

let dir: string;
let app: Application | undefined;
let seq = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-propose-tool-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-m',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

function lastToolResultText(context: Context): string {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return '';
  return last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
}

function seenOf(context: Context): Seen {
  // Providers receive the prompt and tool declarations as leading system messages.
  const system = context.messages.filter(m => m.role === 'system');
  return {
    tools: system.flatMap(m => (m.role === 'system' ? m.toolsAdded ?? [] : [])).map(t => t.name),
    prompt: JSON.stringify(system),
    input: JSON.stringify(context.messages.filter(m => m.role === 'user')),
  };
}

function capture(seen: Seen[], text: string): FauxResponseFactory {
  return async context => {
    seen.push(seenOf(context));
    return fauxAssistantMessage(fauxText(text));
  };
}

function call(name: string, args: Parameters<typeof fauxToolCall>[1], id: string) {
  return fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: 'toolUse' });
}

async function open(handle?: FauxProviderHandle): Promise<Application> {
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testSimulation: true,
    ...(handle ? { testProviders: [handle.provider] } : {}),
    weatherFetch,
  });
  return app;
}

async function send(application: Application, botId: string, prompt: string): Promise<TaskRecord> {
  const task = application.tasks.send(botId, prompt, `pmt-${seq++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

function mainBot(application: Application): BotDefinition {
  return application.bots.list().find(bot => bot.isMain) as BotDefinition;
}

test('weather city answer proposes memory and the next task uses it', async () => {
  const handle = fake();
  const seen: Seen[] = [];
  handle.appendResponses([
    fauxAssistantMessage(fauxText('你想查哪个城市的天气？')),
    call('weather_forecast', { location: '上海', days: 2 }, 'w1'),
    call('propose_memory', { content: CITY, instruction: '上海' }, 'p1'),
    fauxAssistantMessage(fauxText('上海明天小雨。点确认后我会记住你常在上海。')),
    capture(seen, '上海明天小雨'),
  ]);
  const application = await open(handle);
  const daily = mainBot(application).botId;

  await send(application, daily, '明天天气怎么样');
  const answer = await send(application, daily, '上海');
  const cards = application.proposals.listForTask(answer.taskId);
  expect(cards).toEqual([expect.objectContaining({ tool: 'remember', status: 'pending', args: { content: CITY } })]);
  expect(application.tasks.steps(answer.taskId).map(s => [s.label, s.status])).toEqual([
    ['查询天气', 'succeeded'],
    ['提议记忆', 'succeeded'],
  ]);

  application.proposals.confirm(cards[0].proposalId, 'pmt-confirm');
  const next = await send(application, daily, '明天天气怎么样');
  expect(next.memoryContext?.map(m => m.content)).toEqual([CITY]);
  expect(seen[0].input).toContain('我常在上海');
  expect(seen[0].prompt).toContain(USE_MEMORY);
});

test('a city answered in a question card proposes memory with the answer as the instruction', async () => {
  const handle = fake();
  const results: string[] = [];
  const record: FauxResponseFactory = async context => {
    results.push(lastToolResultText(context));
    return fauxAssistantMessage(fauxText('上海明天小雨。点确认后我会记住你常在上海。'));
  };
  handle.appendResponses([
    call(
      'ask_user',
      { title: '查明天天气需要知道城市', questions: [{ id: 'city', prompt: '你想查哪个城市的天气？', kind: 'text' }] },
      'a1'
    ),
    fauxAssistantMessage(fauxText('请在卡片里告诉我城市。')),
    call('weather_forecast', { location: '上海', days: 2 }, 'w1'),
    call('propose_memory', { content: CITY, instruction: '上海' }, 'p1'),
    record,
  ]);
  const application = await open(handle);
  const daily = mainBot(application).botId;

  const asked = await send(application, daily, '明天天气怎么样');
  const [card] = application.questions.listForBot(daily);
  expect(card).toMatchObject({ taskId: asked.taskId, status: 'pending' });
  const { task } = application.questions.answer(card.questionId, {
    answers: { city: '上海' },
    expectedRevision: 1,
    requestId: 'pmt-answer',
  });
  await application.waitForTask(task.taskId, WAIT_MS);

  expect(results[0]).toContain('proposalId');
  expect(application.proposals.listForTask(task.taskId)).toEqual([
    expect.objectContaining({ tool: 'remember', status: 'pending', args: { content: CITY } }),
  ]);
});

test('keyword memory plus tool call yields one card', async () => {
  const handle = fake();
  const results: string[] = [];
  const record: FauxResponseFactory = async context => {
    results.push(lastToolResultText(context));
    return fauxAssistantMessage(fauxText('已生成记忆提议'));
  };
  handle.appendResponses([
    call('propose_memory', { content: '我住在上海', instruction: '我在上海' }, 'p2'),
    record,
    call('propose_memory', { content: '我在上海', instruction: '记住我在上海' }, 'p3'),
    record,
  ]);
  const application = await open(handle);
  const daily = mainBot(application).botId;

  const different = await send(application, daily, '记住我在上海');
  expect(results[0]).toContain('本轮已有记忆提议');
  expect(application.proposals.listForTask(different.taskId)).toHaveLength(1);

  // Same content as the keyword card: the tool lands on that card instead of adding one.
  application.proposals.dismiss(application.proposals.listForTask(different.taskId)[0].proposalId);
  const same = await send(application, daily, '记住我在上海');
  const cards = application.proposals.listForTask(same.taskId);
  expect(cards).toHaveLength(1);
  expect(results[1]).toContain(cards[0].proposalId);
});

test('propose_memory is offered in user chats only', async () => {
  const handle = fake();
  const seen: Seen[] = [];
  const application = await open(handle);
  const specialist = application.bots.create({ name: '小研', purpose: '研究' }, 'pmt-bot').bot;
  const delegate = '交给小研：整理一下今天的重点';
  handle.appendResponses([
    capture(seen, '好的'),
    capture(seen, '好的'),
    call('delegate_to_bot', { delegations: [{ botId: specialist.botId, objective: '整理今天的重点' }], instruction: delegate }, 'd1'),
    capture(seen, '小研已整理'),
    fauxAssistantMessage(fauxText('小研已回复')),
    capture(seen, '已补充回复'),
  ]);
  const daily = mainBot(application).botId;

  await send(application, daily, '你好');
  await send(application, specialist.botId, '你好');
  expect(seen[0].tools).toContain('propose_memory');
  expect(seen[0].prompt).toContain('propose_memory');
  expect(seen[1].tools).toContain('propose_memory');

  const parent = await send(application, daily, delegate);
  const child = application.tasks.list().find(t => t.parentTaskId === parent.taskId);
  expect(child?.origin).toBe('delegation');
  expect(seen[2].tools).not.toContain('propose_memory');

  application.tasks.patch(parent.taskId, {
    status: 'failed',
    routineResult: { action: 'create', routineId: 'r1', summary: '已创建提醒' },
  });
  const retry = application.tasks.retryReply(parent.taskId, 'pmt-reply');
  await application.waitForTask(retry.taskId, WAIT_MS);
  expect(seen[3].tools).toEqual([]);
  expect(seen[3].prompt).not.toContain('propose_memory');
});

test('instructions mention propose_memory only when it is exposed', async () => {
  const application = await open();
  const sent = await send(application, mainBot(application).botId, '你好');
  const base = { task: sent, allowedCreate: true, allowedRoutine: true, allowedDelegate: true, toolNames: [] };

  const offline = buildConversationInstructions({ ...base, live: false });
  expect(offline).not.toContain('propose_memory');
  expect(offline).toContain('你不需要也不能自行保存记忆');

  const live = buildConversationInstructions({ ...base, live: true, hasMemoryProposal: true, hasWeather: true });
  expect(live).toContain('propose_memory');
  expect(live).not.toContain('你不需要也不能自行保存记忆');
  expect(live).toContain('用户回答城市后');
  expect(application.tasks.steps(sent.taskId).map(s => s.toolName)).not.toContain('propose_memory');
});
