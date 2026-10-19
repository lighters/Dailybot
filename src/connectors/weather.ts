export const WEATHER_TIMEOUT_MS = 8000;
export const WEATHER_SOURCE = { name: 'Open-Meteo', url: 'https://open-meteo.com/' } as const;

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const DAILY_FIELDS = [
  'weather_code',
  'temperature_2m_max',
  'temperature_2m_min',
  'precipitation_probability_max',
  'wind_speed_10m_max',
].join(',');
const SERVICE_UNAVAILABLE = '天气服务暂时不可用';
// Open-Meteo's first daily entry is "today" in the place's own timezone, so labels follow the index.
const RELATIVE_DAY_LABELS = ['今天', '明天', '后天'];

const WMO_TEXT: Readonly<Record<number, string>> = {
  0: '晴',
  1: '少云',
  2: '多云',
  3: '阴',
  45: '雾',
  48: '雾',
  51: '毛毛雨',
  53: '毛毛雨',
  55: '毛毛雨',
  56: '冻毛毛雨',
  57: '冻毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '阵雨',
  81: '阵雨',
  82: '强阵雨',
  85: '阵雪',
  86: '阵雪',
  95: '雷阵雨',
  96: '雷阵雨伴冰雹',
  99: '雷阵雨伴冰雹',
};

export interface WeatherDay {
  label?: string;
  date: string;
  weather: string;
  weatherCode: number;
  tempMaxC: number;
  tempMinC: number;
  precipitationProbabilityMax?: number;
  windSpeedMaxKmh?: number;
}

export interface WeatherReport {
  place: {
    name: string;
    admin1?: string;
    country?: string;
    latitude: number;
    longitude: number;
    timezone: string;
  };
  days: WeatherDay[];
  source: typeof WEATHER_SOURCE;
}

/** Message is user-visible Chinese copy, safe to hand to the model. */
export class WeatherError extends Error {}

export type WeatherFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export function describeWeatherCode(code: number): string {
  return WMO_TEXT[code] ?? '未知天气';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

async function getJson(fetcher: WeatherFetch, url: string, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, { signal });
  } catch {
    throw new WeatherError(SERVICE_UNAVAILABLE);
  }
  if (!response.ok) {
    throw new WeatherError(SERVICE_UNAVAILABLE);
  }
  try {
    return await response.json();
  } catch {
    throw new WeatherError(SERVICE_UNAVAILABLE);
  }
}

function parsePlace(body: unknown, location: string): WeatherReport['place'] {
  const results = isRecord(body) ? body.results : undefined;
  if (!Array.isArray(results) || results.length === 0) {
    throw new WeatherError(`找不到地点：${location}`);
  }
  const first: unknown = results[0];
  if (
    !isRecord(first) ||
    typeof first.name !== 'string' ||
    !isNumber(first.latitude) ||
    !isNumber(first.longitude)
  ) {
    throw new WeatherError(SERVICE_UNAVAILABLE);
  }
  const place: WeatherReport['place'] = {
    name: first.name,
    latitude: first.latitude,
    longitude: first.longitude,
    timezone: optionalString(first.timezone) ?? 'auto',
  };
  const admin1 = optionalString(first.admin1);
  const country = optionalString(first.country);
  if (admin1) place.admin1 = admin1;
  if (country) place.country = country;
  return place;
}

function column(daily: Record<string, unknown>, key: string, length: number): unknown[] {
  const values = daily[key];
  if (!Array.isArray(values) || values.length !== length) {
    throw new WeatherError(SERVICE_UNAVAILABLE);
  }
  return values;
}

function parseDays(body: unknown): WeatherDay[] {
  const daily = isRecord(body) ? body.daily : undefined;
  if (!isRecord(daily) || !Array.isArray(daily.time) || daily.time.length === 0) {
    throw new WeatherError(SERVICE_UNAVAILABLE);
  }
  const length = daily.time.length;
  const codes = column(daily, 'weather_code', length);
  const maxes = column(daily, 'temperature_2m_max', length);
  const mins = column(daily, 'temperature_2m_min', length);
  const rain = column(daily, 'precipitation_probability_max', length);
  const wind = column(daily, 'wind_speed_10m_max', length);
  return daily.time.map((date: unknown, i) => {
    const code = codes[i];
    const max = maxes[i];
    const min = mins[i];
    if (typeof date !== 'string' || !isNumber(code) || !isNumber(max) || !isNumber(min)) {
      throw new WeatherError(SERVICE_UNAVAILABLE);
    }
    const day: WeatherDay = {
      ...(RELATIVE_DAY_LABELS[i] ? { label: RELATIVE_DAY_LABELS[i] } : {}),
      date,
      weather: describeWeatherCode(code),
      weatherCode: code,
      tempMaxC: max,
      tempMinC: min,
    };
    const rainValue = rain[i];
    const windValue = wind[i];
    if (isNumber(rainValue)) day.precipitationProbabilityMax = rainValue;
    if (isNumber(windValue)) day.windSpeedMaxKmh = windValue;
    return day;
  });
}

export async function fetchWeather(
  input: { location: string; days: number },
  options: { fetch?: WeatherFetch; signal?: AbortSignal }
): Promise<WeatherReport> {
  const fetcher: WeatherFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const timeout = AbortSignal.timeout(WEATHER_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const geocodeQuery = new URLSearchParams({ name: input.location, count: '1', language: 'zh' });
  const place = parsePlace(
    await getJson(fetcher, `${GEOCODING_URL}?${geocodeQuery}`, signal),
    input.location
  );

  const forecastQuery = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    daily: DAILY_FIELDS,
    timezone: 'auto',
    forecast_days: String(input.days),
  });
  const days = parseDays(await getJson(fetcher, `${FORECAST_URL}?${forecastQuery}`, signal));
  return { place, days, source: WEATHER_SOURCE };
}
