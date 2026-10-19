import { randomUUID } from 'node:crypto';
import { unavailable } from '../evidence/service.js';
import {
  fetchWeather,
  WeatherError,
  type WeatherFetch,
  type WeatherReport,
} from '../connectors/weather.js';
import type { ProductStore } from '../storage/product-store.js';
import type { TaskService } from '../tasks/service.js';

export const WEATHER_CALLS_PER_RUN = 4;
export const WEATHER_DEFAULT_DAYS = 3;
export const WEATHER_MAX_DAYS = 7;
export const WEATHER_LOCATION_MAX = 60;
const CALL_NAME = 'weather.forecast';

function normalizeDays(value: unknown): number | undefined {
  if (value === undefined) return WEATHER_DEFAULT_DAYS;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(WEATHER_MAX_DAYS, Math.max(1, Math.trunc(value)));
}

export class WeatherCapability {
  constructor(
    private store: ProductStore,
    private tasks: TaskService,
    private fetch?: WeatherFetch
  ) {}

  async forecast(args: unknown, runId: string, signal?: AbortSignal): Promise<WeatherReport> {
    if (signal?.aborted) return unavailable();
    let task;
    try {
      task = this.tasks.get(runId);
    } catch {
      return unavailable();
    }
    if (!task || task.cancellationPending || task.status === 'cancelled') return unavailable();
    if (!args || typeof args !== 'object' || Array.isArray(args)) return unavailable();

    const input = args as { location?: unknown; days?: unknown };
    const location = typeof input.location === 'string' ? input.location.trim() : '';
    if (!location || location.length > WEATHER_LOCATION_MAX) {
      throw new WeatherError('请提供要查询天气的城市或地点');
    }

    const row = this.store.db
      .prepare('SELECT COUNT(*) as count FROM capability_calls WHERE run_id = ? AND name = ?')
      .get(runId, CALL_NAME) as { count: number } | undefined;
    if (Number(row?.count ?? 0) >= WEATHER_CALLS_PER_RUN) {
      throw new WeatherError('本次任务的天气查询次数已用完');
    }

    const callId = randomUUID();
    this.store.db
      .prepare('INSERT INTO capability_calls(id, run_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(callId, runId, CALL_NAME, 'started', new Date().toISOString());
    const settle = (status: 'succeeded' | 'failed') => {
      this.store.db.prepare('UPDATE capability_calls SET status = ? WHERE id = ?').run(status, callId);
    };

    const days = normalizeDays(input.days);
    if (days === undefined) {
      settle('failed');
      throw new WeatherError('天气服务暂时不可用');
    }
    try {
      const report = await fetchWeather({ location, days }, { fetch: this.fetch, signal });
      settle('succeeded');
      return report;
    } catch (error) {
      settle('failed');
      throw error instanceof WeatherError ? error : new WeatherError('天气服务暂时不可用');
    }
  }
}
