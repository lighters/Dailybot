import { describe, expect, it } from 'vitest';
import {
  WEATHER_SOURCE,
  WeatherError,
  describeWeatherCode,
  fetchWeather,
  type WeatherFetch,
} from '../src/connectors/weather.js';

const SHANGHAI = {
  results: [
    {
      name: '上海',
      admin1: '上海市',
      country: '中国',
      latitude: 31.22,
      longitude: 121.46,
      timezone: 'Asia/Shanghai',
    },
  ],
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

function fakeFetch(
  geocode: unknown,
  forecast: unknown,
  urls: string[] = []
): WeatherFetch {
  return async url => {
    urls.push(url);
    const body = new URL(url).hostname.startsWith('geocoding') ? geocode : forecast;
    return new Response(JSON.stringify(body));
  };
}

describe('Open-Meteo weather connector', () => {
  it('returns admin1 and country of the first match', async () => {
    const urls: string[] = [];
    const report = await fetchWeather(
      { location: '上海', days: 2 },
      { fetch: fakeFetch(SHANGHAI, FORECAST, urls) }
    );
    expect(report.place).toEqual({
      name: '上海',
      admin1: '上海市',
      country: '中国',
      latitude: 31.22,
      longitude: 121.46,
      timezone: 'Asia/Shanghai',
    });
    expect(report.days).toHaveLength(2);
    expect(report.days[0].label).toBe('今天');
    expect(report.days[1]).toEqual({
      label: '明天',
      date: '2026-10-20',
      weather: '小雨',
      weatherCode: 61,
      tempMaxC: 29.9,
      tempMinC: 21.6,
      precipitationProbabilityMax: 84,
      windSpeedMaxKmh: 18,
    });
    expect(report.source).toEqual(WEATHER_SOURCE);
    expect(urls[0]).toContain('name=%E4%B8%8A%E6%B5%B7&count=1&language=zh');
    expect(urls[1]).toContain('forecast_days=2');
    expect(urls[1]).toContain('timezone=auto');
    expect(urls[1]).toContain('latitude=31.22');
  });

  it('throws 找不到地点 when geocoding has no results', async () => {
    const result = fetchWeather(
      { location: '火星城', days: 1 },
      { fetch: fakeFetch({}, FORECAST) }
    );
    await expect(result).rejects.toBeInstanceOf(WeatherError);
    await expect(result).rejects.toThrow('找不到地点：火星城');
  });

  it('rejects mismatched daily arrays', async () => {
    const broken = {
      daily: { ...FORECAST.daily, temperature_2m_max: [25.6] },
    };
    await expect(
      fetchWeather({ location: '上海', days: 2 }, { fetch: fakeFetch(SHANGHAI, broken) })
    ).rejects.toThrow('天气服务暂时不可用');
  });

  it('maps non-2xx and network errors to 天气服务暂时不可用', async () => {
    const serverError: WeatherFetch = async () => new Response('boom', { status: 500 });
    await expect(
      fetchWeather({ location: '上海', days: 1 }, { fetch: serverError })
    ).rejects.toThrow('天气服务暂时不可用');

    const offline: WeatherFetch = async () => {
      throw new TypeError('fetch failed');
    };
    const result = fetchWeather({ location: '上海', days: 1 }, { fetch: offline });
    await expect(result).rejects.toBeInstanceOf(WeatherError);
    await expect(result).rejects.toThrow('天气服务暂时不可用');
  });

  it('aborts when the caller signal aborts', async () => {
    const controller = new AbortController();
    const hanging: WeatherFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    const result = fetchWeather(
      { location: '上海', days: 1 },
      { fetch: hanging, signal: controller.signal }
    );
    controller.abort();
    await expect(result).rejects.toThrow('天气服务暂时不可用');
  });

  it('labels only the first three days relative to today', async () => {
    const week = {
      daily: Object.fromEntries(
        Object.entries(FORECAST.daily).map(([key, values]) => [
          key,
          Array.from({ length: 4 }, (_, i) => (key === 'time' ? `2026-10-${19 + i}` : values[0])),
        ])
      ),
    };
    const report = await fetchWeather({ location: '上海', days: 4 }, { fetch: fakeFetch(SHANGHAI, week) });
    expect(report.days.map(day => day.label)).toEqual(['今天', '明天', '后天', undefined]);
  });

  it('describeWeatherCode maps WMO codes', () => {
    const expected: Record<number, string> = {
      0: '晴',
      2: '多云',
      3: '阴',
      45: '雾',
      61: '小雨',
      63: '中雨',
      65: '大雨',
      80: '阵雨',
      95: '雷阵雨',
      71: '小雪',
      999: '未知天气',
    };
    for (const [code, text] of Object.entries(expected)) {
      expect(describeWeatherCode(Number(code))).toBe(text);
    }
  });
});
