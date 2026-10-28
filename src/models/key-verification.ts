import {
  createModels,
  InMemoryCredentialStore,
  ModelsError,
  type Credential,
  type Provider,
} from '@earendil-works/pi-ai';
import { AppError } from '../contracts/domain.js';
import { classifyFailure } from './routing/failures.js';
import { modelFetch, TransportError } from './transport.js';

const VERIFICATION_TIMEOUT_MS = 15_000;
const VERIFICATION_MAX_TOKENS = 16;
const VERIFICATION_PROMPT = 'Reply OK.';
const MAX_CAUSE_DEPTH = 5;
const HTTP_ERROR_MIN = 400;
const HTTP_STATUS_MAX = 599;
const PAYMENT_REQUIRED_STATUS = 402;
const NETWORK_CODE = /^(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)$/u;
const MESSAGES = {
  auth: '密钥验证未通过，请检查密钥是否有效及访问权限。',
  network: '暂时无法连接模型服务，请检查网络后重试。',
  quota: '模型服务额度不足或请求受限，请检查额度后重试。',
  other: '密钥验证未完成，请检查模型服务后重试。',
};

export class ApiKeyVerificationError extends AppError {
  constructor(readonly kind: keyof typeof MESSAGES, readonly upstreamStatus?: number) {
    super(MESSAGES[kind], 400);
    this.name = 'ApiKeyVerificationError';
  }
}

export function createCredentialSession(provider: Provider) {
  const models = createModels({
    credentials: new InMemoryCredentialStore(),
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  models.setProvider(provider);
  return models;
}

function transportCode(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    if (current instanceof TransportError) return current.code;
    if (current.name === 'TimeoutError' || current.name === 'AbortError') return 'ETIMEDOUT';
    if ('code' in current && typeof current.code === 'string' && NETWORK_CODE.test(current.code)) return current.code;
    current = current.cause;
  }
  return undefined;
}

export async function verifyApiKey(provider: Provider, key: string, parentSignal: AbortSignal): Promise<Credential> {
  const controller = new AbortController();
  const signal = AbortSignal.any([parentSignal, controller.signal]);
  const timeout = setTimeout(() => controller.abort(), VERIFICATION_TIMEOUT_MS);
  timeout.unref();
  let status: number | undefined;
  let network = false;
  const observeStatus = (value: number) => {
    if (Number.isInteger(value) && value >= HTTP_ERROR_MIN && value <= HTTP_STATUS_MAX) status = value;
  };
  const failure = (error?: unknown, message?: string) => {
    if (status === PAYMENT_REQUIRED_STATUS) return new ApiKeyVerificationError('quota', status);
    const reason = classifyFailure({
      status,
      modelsErrorCode: error instanceof ModelsError ? error.code : undefined,
      transportCode: network || signal.aborted ? 'CONNECTION_FAILED' : transportCode(error),
      // Pi emits this exact transport sentinel; arbitrary upstream wording is never classified.
      message: message === 'Connection error.' ? message : undefined,
    });
    const kind = reason === 'auth' ? 'auth' : reason === 'network' ? 'network' : reason === 'rate_limit' ? 'quota' : 'other';
    return new ApiKeyVerificationError(kind, status);
  };
  let onAbort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    const work = async () => {
      const models = createCredentialSession(provider);
      const credential = await models.login(provider.id, 'api_key', {
        signal,
        notify: () => {},
        prompt: async () => key,
      });
      const available = await models.getAvailable(provider.id, { signal });
      const model = [...available].sort((left, right) =>
        Number(left.reasoning) - Number(right.reasoning)
        || (left.cost.input + left.cost.output) - (right.cost.input + right.cost.output)
      )[0];
      if (!model) throw new ApiKeyVerificationError('other');
      signal.throwIfAborted();
      const fetcher = modelFetch();
      const tracedFetch: typeof fetch = async (input, init) => {
        try {
          const response = await fetcher(input, init);
          observeStatus(response.status);
          return response;
        } catch (error) {
          network = true;
          throw error;
        }
      };
      const result = await models.completeSimple(model, {
        messages: [{ role: 'user', content: VERIFICATION_PROMPT, timestamp: Date.now() }],
      }, {
        signal,
        fetch: tracedFetch,
        onResponse: response => observeStatus(response.status),
        maxTokens: VERIFICATION_MAX_TOKENS,
        timeoutMs: VERIFICATION_TIMEOUT_MS,
        maxRetries: 0,
        cacheRetention: 'none',
        transport: 'sse',
      });
      signal.throwIfAborted();
      const hasAnswer = result.content.some(part => part.type === 'text' && part.text.trim().length > 0);
      const hasToolCall = result.content.some(part => part.type === 'toolCall');
      const completed = result.stopReason === 'stop' || result.stopReason === 'length';
      if (!completed || !hasAnswer || hasToolCall) throw failure(undefined, result.errorMessage);
      if (status !== undefined) throw failure();
      return credential;
    };
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(failure());
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    // Bound the public operation even when a provider ignores cancellation during auth or streaming.
    return await Promise.race([work(), aborted]);
  } catch (error) {
    if (error instanceof ApiKeyVerificationError) throw error;
    throw failure(error);
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
