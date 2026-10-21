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

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const ASK_CITY = '你想查哪个城市的天气？';

const SHANGHAI = {
  results: [{ name: '上海', admin1: '上海市', country: '中国', latitude: 31.22, longitude: 121.46 }],
};
const FORECAST = {
  daily: {
    time: ['2026-10-19', '2026-10-20'],
    weather_code: [3, 61],
    temperature_2m_max: [25.6, 29.9],
    temperature_2m_min: [20.9, 21.6],
    precipitation_probability_max: [40, 84],
    wind_speed_10m_max: [12, 18],
  },
};

let dir: string;
let app: Application | undefined;
let geocodeBody: unknown;
let seq = 0;

const weatherFetch: WeatherFetch = async url => {
  const body = new URL(url).hostname.startsWith('geocoding') ? geocodeBody : FORECAST;
  return new Response(JSON.stringify(body));
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-weather-tool-'));
  geocodeBody = SHANGHAI;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-w',
    models: [{ id: 'w1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

function lastToolResultText(context: Context): string {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return '';
  return last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
}

const reply = (text: string): FauxResponseFactory => async () => fauxAssistantMessage(fauxText(text));

function capture(seen: { tools: string[]; prompt: string }[], text: string): FauxResponseFactory {
  return async context => {
    // Providers receive the prompt and tool declarations as leading system messages.
    const system = context.messages.filter(m => m.role === 'system');
    seen.push({
      tools: system.flatMap(m => (m.role === 'system' ? m.toolsAdded ?? [] : [])).map(t => t.name),
      prompt: JSON.stringify(system),
    });
    return fauxAssistantMessage(fauxText(text));
  };
}

async function open(handle: FauxProviderHandle): Promise<Application> {
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testProviders: [handle.provider],
    weatherFetch,
  });
  return app;
}

async function send(application: Application, botId: string, prompt: string): Promise<TaskRecord> {
  const task = application.tasks.send(botId, prompt, `weather-${seq++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

function mainBot(application: Application): BotDefinition {
  return application.bots.list().find(bot => bot.isMain) as BotDefinition;
}

test('main assistant answers weather with a recorded step', async () => {
  const handle = fake();
  const results: string[] = [];
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('weather_forecast', { location: '上海', days: 2 }, { id: 'w1' }), {
      stopReason: 'toolUse',
    }),
    async context => {
      results.push(lastToolResultText(context));
      return fauxAssistantMessage(fauxText('上海明天小雨'));
    },
  ]);
  const application = await open(handle);
  const task = await send(application, mainBot(application).botId, '明天上海天气怎么样');

  expect(task.status).toBe('succeeded');
  expect(task.response).toContain('上海明天小雨');
  expect(results[0]).toContain('"name":"上海"');
  expect(results[0]).toContain('https://open-meteo.com/');
  expect(application.tasks.steps(task.taskId)).toEqual([
    expect.objectContaining({ toolName: 'weather_forecast', label: '查询天气', status: 'succeeded' }),
  ]);
});

test('instructions include the weather rule for main and specialist bots', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  handle.appendResponses([capture(seen, '好的'), capture(seen, '好的')]);
  const application = await open(handle);
  const specialist = application.bots.create({ name: 'Peak', purpose: '项目管理' }, 'weather-bot').bot;

  await send(application, mainBot(application).botId, '明天天气怎么样');
  await send(application, specialist.botId, '明天天气怎么样');

  expect(seen).toHaveLength(2);
  for (const call of seen) {
    expect(call.prompt).toContain(ASK_CITY);
    expect(call.tools).toContain('weather_forecast');
  }
});

test('reply and summary tasks do not get weather_forecast', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  handle.appendResponses([capture(seen, '已创建计划'), capture(seen, '已补充回复')]);
  const application = await open(handle);
  const source = await send(application, mainBot(application).botId, '每天9点提醒我');
  expect(seen[0].tools).toContain('weather_forecast');

  application.tasks.patch(source.taskId, {
    status: 'failed',
    routineResult: { action: 'create', routineId: 'r1', summary: '已创建每天 09:00 的提醒' },
  });
  const retry = application.tasks.retryReply(source.taskId, 'weather-reply');
  await application.waitForTask(retry.taskId, WAIT_MS);

  expect(application.tasks.get(retry.taskId).origin).toBe('reply');
  expect(seen[1].tools).toEqual([]);
  expect(seen[1].prompt).not.toContain('weather_forecast');
});

test('a delegated specialist gets weather_forecast and the weather rule', async () => {
  const handle = fake();
  const seen: { tools: string[]; prompt: string }[] = [];
  const application = await open(handle);
  const specialist = application.bots.create({ name: '小研', purpose: '研究' }, 'weather-peak').bot;
  const prompt = '交给小研：查一下明天上海天气';
  handle.appendResponses([
    fauxAssistantMessage(
      fauxToolCall(
        'delegate_to_bot',
        { delegations: [{ botId: specialist.botId, objective: '查询明天上海天气' }], instruction: prompt },
        { id: 'd1' }
      ),
      { stopReason: 'toolUse' }
    ),
    capture(seen, '上海明天小雨'),
    reply('Peak 已回复'),
  ]);
  const task = await send(application, mainBot(application).botId, prompt);

  const child = application.tasks.list().find(t => t.parentTaskId === task.taskId);
  expect(child?.origin).toBe('delegation');
  expect(seen).toHaveLength(1);
  expect(seen[0].tools).toContain('weather_forecast');
  expect(seen[0].prompt).toContain(ASK_CITY);
  expect(seen[0].prompt).not.toContain('执行外部工具');
});

test('tool error is returned as readable text and the step is failed', async () => {
  geocodeBody = {};
  const handle = fake();
  const results: string[] = [];
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('weather_forecast', { location: '火星城' }, { id: 'w2' }), {
      stopReason: 'toolUse',
    }),
    async context => {
      results.push(lastToolResultText(context));
      return fauxAssistantMessage(fauxText('找不到这个地点'));
    },
  ]);
  const application = await open(handle);
  const task = await send(application, mainBot(application).botId, '火星城明天天气');

  expect(results).toEqual(['{"error":"找不到地点：火星城"}']);
  expect(application.tasks.steps(task.taskId)).toEqual([
    expect.objectContaining({ toolName: 'weather_forecast', status: 'failed' }),
  ]);
});
