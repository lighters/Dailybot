import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import {
  WEATHER_DEFAULT_DAYS,
  WEATHER_LOCATION_MAX,
  WEATHER_MAX_DAYS,
  type WeatherCapability,
} from '../capabilities/weather.js';
import { WeatherError } from '../connectors/weather.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

export function createWeatherTool(options: { weather: WeatherCapability }): ToolRegistration {
  const { weather } = options;
  return defineTool({
    name: 'weather_forecast',
    description:
      `查询指定城市或地点未来 1–${WEATHER_MAX_DAYS} 天的逐日天气预报（Open-Meteo），返回解析到的地点、天气、气温、降水概率和来源链接。`,
    replay: 'safe',
    parameters: Type.Object({
      location: Type.String({
        minLength: 1,
        maxLength: WEATHER_LOCATION_MAX,
        description: '城市或地点名称，例如“上海”',
      }),
      days: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: WEATHER_MAX_DAYS,
          description: `预报天数，默认 ${WEATHER_DEFAULT_DAYS}`,
        })
      ),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const report = await weather.forecast(args, runId, ctx.abortSignal);
        return { content: [{ type: 'text' as const, text: JSON.stringify(report) }] };
      } catch (err) {
        const error = err instanceof WeatherError ? err.message : '天气服务暂时不可用';
        // isError marks the work-record step failed, so it matches what the chat reply reports.
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error }) }], isError: true };
      }
    },
  });
}
