import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { WeatherCapability } from '../src/capabilities/weather.js';
import { WeatherError, type WeatherFetch } from '../src/connectors/weather.js';

const GEOCODE = {
  results: [{ name: '上海', admin1: '上海市', country: '中国', latitude: 31.22, longitude: 121.46 }],
};

function forecastBody(days: number) {
  const repeat = <T>(value: T) => Array.from({ length: days }, () => value);
  return {
    daily: {
      time: Array.from({ length: days }, (_, i) => `2026-10-${String(19 + i).padStart(2, '0')}`),
      weather_code: repeat(1),
      temperature_2m_max: repeat(25),
      temperature_2m_min: repeat(18),
      precipitation_probability_max: repeat(10),
      wind_speed_10m_max: repeat(9),
    },
  };
}

describe('weather capability', () => {
  let dir: string;
  let store: ProductStore;
  let tasks: TaskService;
  let botId: string;
  let calls: string[];
  let seq = 0;

  const fakeFetch: WeatherFetch = async url => {
    calls.push(url);
    const parsed = new URL(url);
    if (parsed.hostname.startsWith('geocoding')) return new Response(JSON.stringify(GEOCODE));
    return new Response(JSON.stringify(forecastBody(Number(parsed.searchParams.get('forecast_days')))));
  };

  function newRun(): string {
    return tasks.send(botId, '明天上海天气怎么样', `weather-${seq++}`).runId;
  }

  function rows(runId: string) {
    return store.db
      .prepare('SELECT name, status FROM capability_calls WHERE run_id = ? ORDER BY rowid')
      .all(runId) as { name: string; status: string }[];
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-weather-cap-'));
    store = new ProductStore(join(dir, 'product.sqlite'));
    const bots = new BotService(store);
    botId = bots.create({ name: 'WeatherBot', purpose: 'Weather' }, 'req-bot').bot.botId;
    tasks = new TaskService(store, bots, 10, 0);
    calls = [];
  });

  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('returns a report and records a succeeded call', async () => {
    const runId = newRun();
    const weather = new WeatherCapability(store, tasks, fakeFetch);
    const report = await weather.forecast({ location: '上海', days: 2 }, runId);
    expect(report.place.name).toBe('上海');
    expect(report.days).toHaveLength(2);
    expect(rows(runId)).toEqual([{ name: 'weather.forecast', status: 'succeeded' }]);
  });

  it('normalizes days', async () => {
    const weather = new WeatherCapability(store, tasks, fakeFetch);
    const cases: [Record<string, unknown>, string][] = [
      [{ days: 0 }, '1'],
      [{ days: 10 }, '7'],
      [{ days: 2.5 }, '2'],
      [{}, '3'],
    ];
    for (const [extra, expected] of cases) {
      calls = [];
      await weather.forecast({ location: '上海', ...extra }, newRun());
      expect(new URL(calls[1]).searchParams.get('forecast_days')).toBe(expected);
    }

    const runId = newRun();
    calls = [];
    await expect(weather.forecast({ location: '上海', days: '3' }, runId)).rejects.toThrow('天气服务暂时不可用');
    expect(calls).toEqual([]);
    expect(rows(runId)).toEqual([{ name: 'weather.forecast', status: 'failed' }]);
  });

  it('rejects empty or overlong location', async () => {
    const weather = new WeatherCapability(store, tasks, fakeFetch);
    for (const location of ['  ', 'x'.repeat(61)]) {
      await expect(weather.forecast({ location }, newRun())).rejects.toBeInstanceOf(WeatherError);
    }
    expect(calls).toEqual([]);
  });

  it('enforces 4 calls per run', async () => {
    const runId = newRun();
    const weather = new WeatherCapability(store, tasks, fakeFetch);
    for (let i = 0; i < 4; i++) {
      await weather.forecast({ location: '上海', days: 1 }, runId);
    }
    await expect(weather.forecast({ location: '上海', days: 1 }, runId)).rejects.toThrow(
      '本次任务的天气查询次数已用完'
    );
    expect(calls).toHaveLength(8);
  });

  it('is unavailable for a cancelled run', async () => {
    const task = tasks.send(botId, '明天上海天气怎么样', 'weather-cancelled');
    tasks.patch(task.taskId, { status: 'cancelled' });
    const weather = new WeatherCapability(store, tasks, fakeFetch);
    await expect(weather.forecast({ location: '上海' }, task.runId)).rejects.toThrow();
    await expect(weather.forecast({ location: '上海' }, 'missing-run')).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('marks call failed when aborted', async () => {
    const runId = newRun();
    const controller = new AbortController();
    const hanging: WeatherFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    const weather = new WeatherCapability(store, tasks, hanging);
    const result = weather.forecast({ location: '上海' }, runId, controller.signal);
    controller.abort();
    await expect(result).rejects.toThrow('天气服务暂时不可用');
    expect(rows(runId)).toEqual([{ name: 'weather.forecast', status: 'failed' }]);
  });
});
