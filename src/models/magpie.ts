import { createHash } from 'node:crypto';
import {
  createProvider, type Api, type ApiKeyCredential, type Credential, type Model, type Provider, type StreamOptions,
} from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { AppError } from '../contracts/domain.js';
import { curlFetch } from './transport.js';

export const MAGPIE_PROVIDER_ID = 'magpie';
export const DEFAULT_MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1';
const TIMEOUT_MS = 10_000;
const BODY_LIMIT = 1024 * 1024;
const MODEL_LIMIT = 1000;
const CHAT_PATH = '/v1/chat/completions';
const DEFAULT_CONTEXT = 32768;
const DEFAULT_OUTPUT = 4096;
const DEFAULT_KEY = 'magpie-dailybot';
const CONNECTION_ERROR = 'Magpie 连接失败，请检查本机服务与连接配置';
const CONFIG_ERROR = 'Magpie 地址必须是本机 HTTP 地址，路径仅支持根目录或 /v1';
const DIRECTORY_ERROR = 'Magpie 模型目录无效或没有可用的聊天模型';
const directFetch = curlFetch();
type ChatModel = Model<'openai-completions'>;
type Config = { baseUrl: string; key: string; identity: string };

export class MagpieAuthorizationError extends AppError {
  constructor(status: number) {
    super('Magpie 未接受当前授权，请检查密钥后重新连接。', status);
  }
}

export function parseMagpieBaseUrl(raw: string): string {
  const value = raw.trim();
  // Check the literal authority/path before URL canonicalization accepts numeric aliases or removes dot segments.
  const match = /^http:\/\/(127\.0\.0\.1|localhost)(?::([0-9]+))?(\/v1\/?|\/)?$/u.exec(value);
  if (!match) throw new AppError(CONFIG_ERROR);
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AppError(CONFIG_ERROR);
  }
  try {
    return `${new URL(value).origin}/v1`;
  } catch {
    throw new AppError(CONFIG_ERROR);
  }
}

function configOf(credential: Credential | undefined): Config | undefined {
  if (credential?.type !== 'api_key' || !credential.env?.MAGPIE_BASE_URL) return undefined;
  const baseUrl = parseMagpieBaseUrl(credential.env.MAGPIE_BASE_URL);
  const key = credential.key?.trim() || DEFAULT_KEY;
  if (/[\r\n\0]/u.test(key)) throw new AppError(CONNECTION_ERROR);
  const identity = createHash('sha256').update(JSON.stringify([baseUrl, key])).digest('hex');
  return { baseUrl, key, identity };
}

/** The transport is always direct; neither caller fetch/proxy overrides nor redirects can move credentials off loopback. */
const magpieFetch: typeof fetch = async (input, init) => {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const baseUrl = parseMagpieBaseUrl(url.origin);
    if (!['/api/hello', '/v1/models', CHAT_PATH].includes(url.pathname) || url.search || url.hash) {
      throw new AppError(CONNECTION_ERROR);
    }
    const signal = url.pathname === CHAT_PATH
      ? request.signal : AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const headers = new Headers(request.headers);
    headers.set('user-agent', 'Dailybot/1.0');
    const response = await directFetch(new URL(url.pathname, baseUrl), {
      method: request.method, headers, signal, redirect: 'manual',
      body: request.body ? await request.arrayBuffer() : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        return new Response(null, { status: response.status });
      }
      throw new AppError(CONNECTION_ERROR, 503);
    }
    reader = response.body?.getReader();
    const bodyReader = reader;
    let size = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          signal.throwIfAborted();
          const chunk = await bodyReader?.read();
          if (!chunk || chunk.done) {
            controller.close();
            return;
          }
          size += chunk.value.byteLength;
          if (size > BODY_LIMIT) throw new AppError(CONNECTION_ERROR, 503);
          controller.enqueue(chunk.value);
        } catch {
          await bodyReader?.cancel().catch(() => undefined);
          controller.error(new AppError(CONNECTION_ERROR, 503));
        }
      },
      cancel: () => bodyReader?.cancel(),
    });
    return new Response(body, { status: response.status, headers: response.headers });
  } catch {
    await reader?.cancel().catch(() => undefined);
    throw new AppError(CONNECTION_ERROR, 503);
  }
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

const PRICE_SCALE = 1_000_000;
const PRICE_TEXT_LIMIT = 48;

function perMillion(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.length > PRICE_TEXT_LIMIT || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) {
    return undefined;
  }
  const rate = Number(value) * PRICE_SCALE;
  if (!Number.isFinite(rate) || rate < 0 || (rate === 0 && /[1-9]/u.test(value))) return undefined;
  return rate;
}

export function magpieOutputPrice(model: Model<string>): number | undefined {
  return 'magpiePricingKnown' in model && model.magpiePricingKnown === true ? model.cost.output : undefined;
}

function directory(value: unknown, baseUrl: string): ChatModel[] {
  if (!record(value) || !Array.isArray(value.data) || value.data.length > MODEL_LIMIT) {
    throw new AppError(DIRECTORY_ERROR);
  }
  const models: ChatModel[] = [];
  const ids = new Set<string>();
  for (const entry of value.data) {
    if (!record(entry) || typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 160
      || /[\u0000-\u001f\u007f]/u.test(entry.id)) {
      throw new AppError(DIRECTORY_ERROR);
    }
    if (ids.has(entry.id)) throw new AppError(DIRECTORY_ERROR);
    ids.add(entry.id);
    if (entry.display_name !== undefined && (typeof entry.display_name !== 'string' || !entry.display_name.trim())) {
      throw new AppError(DIRECTORY_ERROR);
    }
    for (const field of ['reasoning', 'tool_call']) {
      if (entry[field] !== undefined && typeof entry[field] !== 'boolean') throw new AppError(DIRECTORY_ERROR);
    }
    for (const field of ['context_window', 'max_output_tokens']) {
      if (entry[field] !== undefined && !positiveInteger(entry[field])) throw new AppError(DIRECTORY_ERROR);
    }
    const modalities = entry.modalities;
    const inputModalities = record(modalities) ? modalities.input : modalities;
    if (modalities !== undefined && (!Array.isArray(inputModalities)
      || !inputModalities.every(item => typeof item === 'string'))) {
      throw new AppError(DIRECTORY_ERROR);
    }
    if (entry.tool_call === false || (Array.isArray(inputModalities) && !inputModalities.includes('text'))) continue;
    if (entry.type !== undefined && entry.type !== 'chat' && entry.type !== 'model') continue;
    const contextWindow = positiveInteger(entry.context_window) ? entry.context_window : DEFAULT_CONTEXT;
    const maxTokens = positiveInteger(entry.max_output_tokens) ? entry.max_output_tokens : DEFAULT_OUTPUT;
    const pricing = record(entry.pricing) ? entry.pricing : {};
    const inputPrice = perMillion(pricing.prompt);
    const outputPrice = perMillion(pricing.completion);
    const priced = outputPrice !== undefined;
    const model = {
      magpiePricingKnown: priced,
      id: entry.id,
      name: typeof entry.display_name === 'string' ? entry.display_name : entry.id,
      api: 'openai-completions' as const, provider: MAGPIE_PROVIDER_ID, baseUrl,
      reasoning: entry.reasoning === true,
      contextWindow, maxTokens: Math.min(maxTokens, contextWindow),
      input: Array.isArray(inputModalities) && inputModalities.includes('image')
        ? ['text' as const, 'image' as const] : ['text' as const],
      // Missing prices stay marked unknown; numeric placeholders satisfy Pi without implying a free route.
      cost: {
        input: inputPrice ?? 0, output: outputPrice ?? 0,
        cacheRead: perMillion(pricing.input_cache_read) ?? 0, cacheWrite: perMillion(pricing.input_cache_write) ?? 0,
      },
    };
    models.push(model);
  }
  return models;
}

async function readDirectory(config: Config, signal: AbortSignal): Promise<ChatModel[]> {
  try {
    const options = {
      headers: { authorization: `Bearer ${config.key}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    };
    async function readJson(url: string): Promise<unknown> {
      const response = await magpieFetch(url, options);
      if (!response.ok) throw new MagpieAuthorizationError(response.status);
      return response.json();
    }
    const hello = await readJson(`${new URL(config.baseUrl).origin}/api/hello`);
    if (!record(hello) || hello.name !== 'magpie') throw new AppError(CONNECTION_ERROR);
    const body = await readJson(`${config.baseUrl}/models`);
    return directory(body, config.baseUrl);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(CONNECTION_ERROR, 503);
  }
}

export async function verifyMagpieConnection(baseUrl: string, key: string, signal: AbortSignal): Promise<Credential> {
  const credential: ApiKeyCredential = {
    type: 'api_key', key: key.trim() || DEFAULT_KEY, env: { MAGPIE_BASE_URL: parseMagpieBaseUrl(baseUrl) },
  };
  const config = configOf(credential);
  if (!config) throw new AppError(CONNECTION_ERROR);
  const models = await readDirectory(config, signal);
  if (models.length === 0) throw new AppError(DIRECTORY_ERROR);
  return credential;
}

export function magpieProvider(): Provider {
  let catalog: readonly ChatModel[] = [];
  let catalogIdentity: string | undefined;
  let connection = new AbortController();
  const implementation: Provider = createProvider<'openai-completions'>({
    id: MAGPIE_PROVIDER_ID, name: 'Magpie', models: [],
    auth: { apiKey: {
      name: 'Magpie API Key',
      resolve: async ({ credential, signal }) => {
        signal.throwIfAborted();
        const config = configOf(credential);
        if (!config) return undefined;
        return {
          auth: { apiKey: config.key, baseUrl: config.baseUrl },
          env: { MAGPIE_BASE_URL: config.baseUrl }, source: 'stored credential',
        };
      },
    } },
    api: openAICompletionsApi(),
  });
  function available(credential: Credential | undefined) {
    const config = configOf(credential);
    return config && config.identity === catalogIdentity ? catalog : [];
  }
  function requestOptions<T extends StreamOptions | undefined>(model: Model<Api>, options: T) {
    const authenticatedFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const config = configOf({
        type: 'api_key',
        key: request.headers.get('authorization')?.replace(/^Bearer /u, ''),
        env: { MAGPIE_BASE_URL: new URL(request.url).origin },
      });
      if (!config || config.identity !== catalogIdentity) throw new AppError(CONNECTION_ERROR, 503);
      const signal = AbortSignal.any([request.signal, connection.signal]);
      const response = await magpieFetch(request, { signal });
      if (!response.ok) {
        signal.throwIfAborted();
        // Pi invokes its response hook only for successful requests. Report the status without gateway headers or body.
        await options?.onResponse?.({ status: response.status, headers: {} }, model);
      }
      return response;
    };
    return { ...options, fetch: authenticatedFetch, maxRetries: 0 };
  }
  return {
    ...implementation,
    getModels: () => catalog,
    getAllModels: () => catalog,
    filterModels: (_models, credential) => available(credential),
    filterAllModels: (_models, credential) => available(credential),
    async refreshModels(context) {
      const config = configOf(context.credential);
      if (config?.identity !== catalogIdentity || !config) {
        await context.publish({ update: () => {
          connection.abort();
          connection = new AbortController();
          catalog = [];
          catalogIdentity = undefined;
        } });
      }
      if (!config || !context.allowNetwork) return;
      const fetched = await readDirectory(config, context.signal);
      await context.publish({ update: () => { catalog = fetched; catalogIdentity = config.identity; } });
    },
    stream: (model, context, options) => implementation.stream(model, context, requestOptions(model, options)),
    streamSimple: (model, context, options) => implementation.streamSimple(model, context, requestOptions(model, options)),
  };
}
