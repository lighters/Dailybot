import { createProvider, type ApiKeyAuth, type Provider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { AppError } from '../contracts/domain.js';
import { callGateway, usageOf } from './free-model.js';

export const ENTERPRISE_PROVIDER_ID = 'dailybot-enterprise';
export const ENTERPRISE_CODE_MAX = 512;
export const ENTERPRISE_MODEL_ID = 'gpt-6.1-terra';
const CONTEXT_TOKENS = 32768;
const OUTPUT_TOKENS = 8192;
const AUTH_INVALID = '企业授权码无效或已被撤销，请联系管理员。';
const AUTH_UNAVAILABLE = '暂时无法验证企业授权，请稍后重试。';

const authorization: ApiKeyAuth = {
  name: '企业授权码',
  resolve: async ({ credential, signal }) => {
    signal.throwIfAborted();
    return credential?.type === 'api_key' && credential.key
      ? { auth: { apiKey: credential.key }, source: 'stored credential' } : undefined;
  },
};

export function enterpriseProvider(gatewayUrl: string): Provider {
  return createProvider({
    id: ENTERPRISE_PROVIDER_ID,
    name: '企业模型',
    auth: { apiKey: authorization },
    models: [{
      id: ENTERPRISE_MODEL_ID, name: '企业模型', provider: ENTERPRISE_PROVIDER_ID,
      api: 'openai-completions', baseUrl: `${gatewayUrl}/v1`, reasoning: false,
      contextWindow: CONTEXT_TOKENS, maxTokens: OUTPUT_TOKENS, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
    api: openAICompletionsApi(),
  });
}

export async function verifyEnterpriseCode(url: string, raw: string, signal: AbortSignal): Promise<string> {
  const code = raw.trim();
  if (!code.startsWith('dbe_') || code.length > ENTERPRISE_CODE_MAX || /[\s\u0000-\u001f\u007f]/u.test(code)) {
    throw new AppError(AUTH_INVALID);
  }
  const reply = await callGateway(url, '/v1/usage', { method: 'GET', token: code, signal });
  signal.throwIfAborted();
  if (reply.kind === 'error' && (reply.status === 401 || reply.status === 403)) throw new AppError(AUTH_INVALID);
  if (reply.kind !== 'ok' || !usageOf(reply.body)) throw new AppError(AUTH_UNAVAILABLE, 503);
  return code;
}
