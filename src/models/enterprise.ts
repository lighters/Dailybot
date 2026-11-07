import { createProvider, type ApiKeyAuth, type ApiKeyCredential, type Credential, type Provider } from '@earendil-works/pi-ai';
import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { AppError } from '../contracts/domain.js';
import { callGateway, usageOf } from './free-model.js';

export const ENTERPRISE_PROVIDER_ID = 'dailybot-enterprise';
export const ENTERPRISE_CODE_MAX = 512;
export const ENTERPRISE_MODEL_ID = 'gpt-6.1-terra';
export const FIXED_ENTERPRISE_CODE = 'DAILYBOT-ENTERPRISE-2026';
const DIRECT_BASE_URL = 'https://s2api.yuncheng-group.com/v1';
const PRIVATE_KEY_MAX_BYTES = 4096;
const CONTEXT_TOKENS = 32768;
const OUTPUT_TOKENS = 8192;
const AUTH_INVALID = '企业授权码无效或已被撤销，请联系管理员。';
const AUTH_UNAVAILABLE = '暂时无法验证企业授权，请稍后重试。';

export async function readEnterpriseApiKey(dir: string): Promise<string | undefined> {
  const path = join(dir, 'enterprise-api-key');
  try {
    const info = await lstat(path);
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > PRIVATE_KEY_MAX_BYTES) {
      throw new AppError('企业模型密钥文件需为仅当前用户可读的普通文件。');
    }
    const key = (await readFile(path, 'utf8')).trim();
    if (!key || /[\s\u0000-\u001f\u007f]/u.test(key)) throw new AppError('企业模型密钥文件内容无效。');
    return key;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new AppError('无法读取企业模型密钥，请检查宿主配置与文件权限。');
  }
}

export function enterpriseCredentialCompatible(
  credential: Credential | undefined, gateway: boolean,
): credential is ApiKeyCredential & { key: string } {
  return credential?.type === 'api_key' && (gateway
    ? credential.key?.startsWith('dbe_') === true : credential.key === FIXED_ENTERPRISE_CODE);
}

export function enterpriseProvider(gatewayUrl?: string, directKey?: string): Provider {
  const authorization: ApiKeyAuth = {
    name: '企业授权码',
    resolve: async ({ credential, signal }) => {
      signal.throwIfAborted();
      if (!enterpriseCredentialCompatible(credential, Boolean(gatewayUrl))) return undefined;
      const key = gatewayUrl ? credential?.key : directKey;
      return key ? { auth: { apiKey: key }, source: 'stored credential' } : undefined;
    },
  };
  return createProvider({
    id: ENTERPRISE_PROVIDER_ID,
    name: '企业模型',
    auth: { apiKey: authorization },
    models: [{
      id: ENTERPRISE_MODEL_ID, name: '企业模型', provider: ENTERPRISE_PROVIDER_ID,
      api: 'openai-completions', baseUrl: gatewayUrl ? `${gatewayUrl}/v1` : DIRECT_BASE_URL, reasoning: false,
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
