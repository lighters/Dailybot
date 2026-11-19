import { configureAuthTransport } from './transport.js';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createModels, type AuthInteraction, type Credential, type Provider } from '@earendil-works/pi-ai';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { FileCredentials } from './credentials.js';
import {
  DEFAULT_MAGPIE_BASE_URL, MAGPIE_PROVIDER_ID, MagpieAuthorizationError, magpieProvider, verifyMagpieConnection,
} from './magpie.js';
import { ApiKeyVerificationError, createCredentialSession, verifyApiKey } from './key-verification.js';
import { FREE_PROVIDER_ID, callGateway, freeProvider, tokenOf, usageOf, type FreeUsage } from './free-model.js';
import {
  ENTERPRISE_PROVIDER_ID, FIXED_ENTERPRISE_CODE, enterpriseCredentialCompatible, enterpriseProvider, verifyEnterpriseCode,
} from './enterprise.js';
import { ProductStore } from '../storage/product-store.js';
import { AppError, type ModelSelection } from '../contracts/domain.js';
import {
  MODEL_NOT_CONNECTED_MESSAGE,
  MODEL_UNAVAILABLE_MESSAGE,
  type ModelAvailability,
} from '../contracts/model-availability.js';
import {
  readBudgetSettings,
  readLegacySelection,
  readRuntimeSettings,
  todayLiveCalls,
  updateBudgetSettings,
} from './budget-settings.js';
import { readContextSettings, updateContextSettings } from '../bots/summary.js';
import type { RequestBudget } from '../runtime/budget.js';
import { ModelHealth } from './routing/health.js';
import { ModelRouter } from './routing/router.js';
import type { ModelPreference } from './routing/policy.js';
import type { FreeErrorType } from '../contracts/free-errors.js';

// The free provider has its own redeem/disconnect flow, so the generic connection endpoints never touch it.
const RESERVED_PROVIDERS: ReadonlySet<string> = new Set(['faux', 'dailybot', FREE_PROVIDER_ID, ENTERPRISE_PROVIDER_ID]);
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const PROVIDER_MISSING = '模型服务不存在';
const LOGIN_BUSY = '已有一个授权正在进行';
const OAUTH_UNSUPPORTED = '该模型服务不支持订阅授权';
const API_KEY_NOT_SAVED = 'API key 未保存，请检查后重试';
const CATALOG_UNREADABLE = '模型授权存储无法读取，请检查后重试';
const MODEL_NEEDS_REAUTH_MESSAGE = '模型授权已失效，请重新连接模型服务';
const MODEL_PREFERENCE_KEY = 'model-preference';
const MODEL_PREFERENCE_UNAVAILABLE = '指定的默认模型当前不可用，请重新选择模型或切回自动选择。';
const LOGIN_OTHER_PROVIDER = '没有该模型服务的进行中授权';
const NO_PENDING_CALLBACK = '没有等待中的授权';
const FREE_NOT_OPEN = '免费模型暂未开放';
const FREE_INVITE_INVALID = '邀请码无效或已使用';
const FREE_UNREACHABLE = '暂时无法连接免费模型服务，请稍后重试';
const FREE_USAGE_UNAVAILABLE = '暂时无法读取免费额度';
const FREE_NOT_CONNECTED = '尚未连接免费模型';
const FREE_DEVICE_FALLBACK = 'Dailybot';
const DEVICE_NAME_MAX_LENGTH = 64;
const DEVICE_AUTH_ERRORS: ReadonlySet<FreeErrorType> = new Set(['invalid_token', 'device_revoked']);
const NETWORK_CODES = /^(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EADDRINUSE|EACCES|UND_ERR_CONNECT_TIMEOUT)$/u;

type AuthKind = 'oauth' | 'api_key';
type ConnectionStatus = 'disconnected' | 'connected' | 'needs_reauth';
interface LoginState {
  status: 'idle' | 'pending' | 'connected' | 'failed';
  providerId?: string;
  url?: string;
  host?: string;
  message?: string;
}
export type FreeUsageView = ({ available: true } & FreeUsage) | { available: false; message: string };
export interface ConnectionInfo {
  providerId: string;
  name: string;
  authTypes: { type: AuthKind; name: string; subscription: boolean }[];
  status: ConnectionStatus;
  connectedType?: AuthKind;
}

function connectionRank(connection: ConnectionInfo): number {
  if (connection.status !== 'disconnected') return 0;
  return connection.authTypes.some(auth => auth.subscription) ? 1 : 2;
}
function compareConnections(left: ConnectionInfo, right: ConnectionInfo): number {
  return connectionRank(left) - connectionRank(right) || left.name.localeCompare(right.name);
}

export class ModelService {
  readonly health: ModelHealth;
  readonly router: ModelRouter;
  readonly credentials: FileCredentials;
  readonly models: ReturnType<typeof createModels>;
  readonly provider: Provider;
  /** Unwrapped providers for the router, which reserves budget per candidate attempt itself. */
  readonly rawProviders: ReadonlyMap<string, Provider>;
  private login: LoginState = { status: 'idle' };
  private catalogError?: string;
  private catalogRefreshGeneration = 0;
  private magpieCatalogError?: string;
  private credentialsUnreadable = false;
  private storedCredentialCount?: number;
  private controller?: AbortController;
  private loginWork?: Promise<void>;
  private manual?: (value: string) => void;
  private closed = false;
  private connectionGeneration = 0;
  private readonly connectionOperations = new Map<string, { generation: number; controller: AbortController }>();
  private readonly connectionWork = new Set<Promise<unknown>>();
  constructor(
    dir: string,
    private store: ProductStore,
    readonly budget: RequestBudget,
    testProviders: readonly Provider[] = [],
    private readonly freeGatewayUrl?: string,
    private readonly enterpriseGatewayUrl?: string,
    private readonly enterpriseApiKey?: string,
    private readonly testSimulation = false,
  ) {
    configureAuthTransport();
    this.credentials = new FileCredentials(join(dir, 'credentials.json'));
    this.models = createModels({ credentials: this.credentials, authContext: { env: async () => undefined, fileExists: async () => false } });
    const raw = new Map<string, Provider>();
    const free = freeGatewayUrl ? [freeProvider(freeGatewayUrl)] : [];
    const enterprise = enterpriseGatewayUrl || enterpriseApiKey ? [enterpriseProvider(enterpriseGatewayUrl, enterpriseApiKey)] : [];
    for (const provider of [...builtinProviders(), magpieProvider(), ...free, ...enterprise, ...testProviders]) {
      raw.set(provider.id, provider);
    }
    // Direct registrations serve legacy tasks that name a real provider; they stay metered.
    for (const provider of raw.values()) this.models.setProvider(budget.wrap(provider, () => {}));
    this.rawProviders = raw;
    const openai = raw.get('openai');
    if (!openai) throw new Error('Pi 模型目录缺少 openai');
    this.provider = openai;
    this.health = new ModelHealth(store);
    this.router = new ModelRouter({
      models: this.models,
      health: this.health,
      preference: () => this.modelPreference(),
    });
    const selected = store.get<ModelSelection>('settings', 'model');
    if (selected?.mode === 'chatgpt' && selected.providerId === 'openai' && selected.modelId === 'gpt-6-astra') {
      store.put('settings', 'model', { ...selected, modelId: 'gpt-6.1-sol' });
    }
    if (!store.get('settings', 'host-id')) store.put('settings', 'host-id', randomUUID());
  }
  selection(): ModelSelection {
    return readLegacySelection(this.store) ?? { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' };
  }
  private modelPreference(): ModelPreference | null {
    return this.store.get<ModelPreference | null>('settings', MODEL_PREFERENCE_KEY) ?? null;
  }
  updateModelPreference(model: ModelPreference | null) {
    if (model && !this.modelChoices().some(choice => choice.providerId === model.providerId && choice.modelId === model.modelId)) {
      throw new AppError(MODEL_PREFERENCE_UNAVAILABLE, 409);
    }
    this.store.transaction(() => this.store.put('settings', MODEL_PREFERENCE_KEY, model));
    return { modelPreference: model };
  }
  private modelChoices() {
    if (this.credentialsUnreadable || this.catalogError) return [];
    return this.router.selectableModels()
      .map(model => ({ ...model, providerName: this.rawProviders.get(model.providerId)?.name ?? model.providerId }))
      .sort((left, right) => left.providerName.localeCompare(right.providerName) || left.modelId.localeCompare(right.modelId));
  }
  async connections(): Promise<ConnectionInfo[]> {
    const stored = new Map<string, AuthKind>();
    for (const info of await this.storedCredentials()) stored.set(info.providerId, info.type);
    const items: ConnectionInfo[] = [];
    for (const provider of this.rawProviders.values()) {
      if (RESERVED_PROVIDERS.has(provider.id)) continue;
      const authTypes: ConnectionInfo['authTypes'] = [];
      const { oauth, apiKey } = provider.id === MAGPIE_PROVIDER_ID ? {} : provider.auth;
      if (oauth) authTypes.push({ type: 'oauth', name: oauth.name, subscription: oauth.isSubscription === true });
      if (apiKey?.login) authTypes.push({ type: 'api_key', name: apiKey.name, subscription: false });
      const connectedType = stored.get(provider.id);
      let status: ConnectionStatus = 'disconnected';
      if (connectedType) status = this.health.needsReauth(provider.id) ? 'needs_reauth' : 'connected';
      items.push({ providerId: provider.id, name: provider.name, authTypes, status, connectedType });
    }
    return items.sort(compareConnections);
  }
  availability(): ModelAvailability {
    if (this.credentialsUnreadable || this.catalogError) {
      return {
        mode: 'unavailable',
        canRun: false,
        reason: this.catalogError ?? CATALOG_UNREADABLE,
      };
    }
    if (this.router.connected()) {
      return { mode: 'live', canRun: true };
    }
    if (this.modelPreference()) {
      return { mode: 'unavailable', canRun: false, reason: MODEL_PREFERENCE_UNAVAILABLE };
    }
    if (this.magpieCatalogError) {
      return {
        mode: 'unavailable',
        canRun: false,
        reason: this.magpieCatalogError,
      };
    }
    if ((this.storedCredentialCount ?? 0) > 0) {
      const needsReauth = this.health.snapshot().needsReauth.size > 0;
      return {
        mode: 'unavailable',
        canRun: false,
        reason: needsReauth ? MODEL_NEEDS_REAUTH_MESSAGE : MODEL_UNAVAILABLE_MESSAGE,
      };
    }
    if (this.testSimulation) {
      return { mode: 'simulation', canRun: true };
    }
    return {
      mode: 'unconfigured',
      canRun: false,
      reason: MODEL_NOT_CONNECTED_MESSAGE,
    };
  }
  private async storedCredentials() {
    try {
      const list = await this.credentials.list();
      this.credentialsUnreadable = false;
      this.storedCredentialCount = list.length;
      return list;
    } catch {
      this.credentialsUnreadable = true;
      this.storedCredentialCount = undefined;
      this.catalogError = CATALOG_UNREADABLE;
      return [];
    }
  }
  /** Never throws: an unreadable catalog leaves nothing routable and is reported through status(). */
  async refreshCatalog(): Promise<void> {
    const generation = ++this.catalogRefreshGeneration;
    try {
      const list = await this.credentials.list();
      if (generation !== this.catalogRefreshGeneration) return;
      this.credentialsUnreadable = false;
      this.storedCredentialCount = list.length;
    } catch {
      if (generation !== this.catalogRefreshGeneration) return;
      this.credentialsUnreadable = true;
      this.storedCredentialCount = undefined;
      this.catalogError = CATALOG_UNREADABLE;
      return;
    }
    try {
      const refreshed = await this.models.refresh({ providers: [MAGPIE_PROVIDER_ID], force: true });
      // A reconnect may have refreshed a different credential while the old request was in flight.
      if (generation !== this.catalogRefreshGeneration) return;
      const error = refreshed.errors.get(MAGPIE_PROVIDER_ID);
      if (error instanceof MagpieAuthorizationError) {
        this.health.markNeedsReauth(MAGPIE_PROVIDER_ID, new Date());
        this.magpieCatalogError = error.message;
      } else {
        this.magpieCatalogError = error ? '无法刷新 Magpie 模型目录，请确认网关正在运行后重试。' : undefined;
      }
      await this.router.refresh();
      if (generation === this.catalogRefreshGeneration) this.catalogError = undefined;
    } catch {
      if (generation === this.catalogRefreshGeneration) this.catalogError = CATALOG_UNREADABLE;
    }
  }
  async status() {
    const budget = readBudgetSettings(this.store);
    const runtime = readRuntimeSettings(this.store);
    const context = readContextSettings(this.store);
    const connections = await this.connections();
    const free = await this.freeStatus();
    const enterprise = {
      available: Boolean(this.enterpriseGatewayUrl || this.enterpriseApiKey),
      mode: this.enterpriseGatewayUrl ? 'gateway' : 'fixed',
      status: await this.enterpriseStatus(),
    };
    const magpie = await this.magpieStatus();
    return {
      connections,
      routing: this.router.preview(),
      modelPreference: this.modelPreference(),
      modelChoices: this.modelChoices(),
      budget,
      maxConcurrentRequests: runtime.maxConcurrentRequests,
      autoSummary: context.autoSummary,
      liveLimit: budget.dailyLiveRequests,
      liveUsed: todayLiveCalls(this.store),
      lifetimeLiveUsed: this.store.liveCalls(),
      login: { ...this.login },
      catalogError: this.catalogError,
      free,
      enterprise,
      magpie,
      availability: this.availability(),
    };
  }
  private async enterpriseStatus(): Promise<ConnectionStatus> {
    if (!(this.enterpriseGatewayUrl || this.enterpriseApiKey)) return 'disconnected';
    if (!(await this.storedCredentials()).some(item => item.providerId === ENTERPRISE_PROVIDER_ID)) return 'disconnected';
    let credential: Credential | undefined;
    try {
      credential = await this.credentials.read(ENTERPRISE_PROVIDER_ID);
    } catch {
      this.credentialsUnreadable = true;
      this.catalogError = CATALOG_UNREADABLE;
      return 'needs_reauth';
    }
    if (!credential) return 'disconnected';
    if (!enterpriseCredentialCompatible(credential, Boolean(this.enterpriseGatewayUrl))) return 'needs_reauth';
    return this.health.needsReauth(ENTERPRISE_PROVIDER_ID) ? 'needs_reauth' : 'connected';
  }
  activateEnterprise(code: string, parentSignal?: AbortSignal) {
    return this.trackConnectionWork(this.activateEnterpriseOperation(code, parentSignal));
  }
  private async activateEnterpriseOperation(code: string, parentSignal?: AbortSignal) {
    if (!(this.enterpriseGatewayUrl || this.enterpriseApiKey)) throw new AppError('企业模型连接未配置，请联系管理员。', 503);
    const operation = this.startConnectionOperation(ENTERPRISE_PROVIDER_ID);
    const signal = parentSignal ? AbortSignal.any([parentSignal, operation.controller.signal]) : operation.controller.signal;
    signal.throwIfAborted();
    const key = this.enterpriseGatewayUrl ? await verifyEnterpriseCode(this.enterpriseGatewayUrl, code, signal) : code.trim();
    if (!this.enterpriseGatewayUrl && key !== FIXED_ENTERPRISE_CODE) throw new AppError('企业授权码不正确。');
    await this.saveCredential(ENTERPRISE_PROVIDER_ID, { type: 'api_key', key }, operation.generation, signal);
    return this.status();
  }
  disconnectEnterprise() {
    return this.trackConnectionWork(this.disconnectEnterpriseOperation());
  }
  private async disconnectEnterpriseOperation() {
    this.startConnectionOperation(ENTERPRISE_PROVIDER_ID);
    await this.credentials.delete(ENTERPRISE_PROVIDER_ID);
    await this.connectionChanged(ENTERPRISE_PROVIDER_ID);
    return this.status();
  }
  async enterpriseUsage(): Promise<FreeUsageView> {
    if (!this.enterpriseGatewayUrl) return { available: false, message: '固定授权模式不提供企业额度查询' };
    const credential = await this.credentials.read(ENTERPRISE_PROVIDER_ID);
    if (!credential) return { available: false, message: '企业模型未启用' };
    if (!enterpriseCredentialCompatible(credential, true)) {
      return { available: false, message: '企业授权模式已变更，请重新授权' };
    }
    const reply = await callGateway(this.enterpriseGatewayUrl, '/v1/usage', { method: 'GET', token: credential.key });
    const current = await this.credentials.read(ENTERPRISE_PROVIDER_ID);
    if (current?.type !== 'api_key' || current.key !== credential.key) {
      return { available: false, message: '企业授权已变更，请重新读取额度' };
    }
    if (reply.kind === 'error' && (reply.status === 401 || reply.status === 403)) {
      this.health.markNeedsReauth(ENTERPRISE_PROVIDER_ID, new Date());
    }
    const usage = reply.kind === 'ok' ? usageOf(reply.body) : undefined;
    return usage ? { available: true, ...usage } : { available: false, message: '暂时无法读取企业额度' };
  }
  private async magpieStatus() {
    const credential = await this.credentials.read(MAGPIE_PROVIDER_ID).catch(() => {
      this.credentialsUnreadable = true;
      this.storedCredentialCount = undefined;
      this.catalogError = CATALOG_UNREADABLE;
      return undefined;
    });
    const baseUrl = credential?.type === 'api_key' ? credential.env?.MAGPIE_BASE_URL : undefined;
    return {
      baseUrl: typeof baseUrl === 'string' ? baseUrl : DEFAULT_MAGPIE_BASE_URL,
      modelCount: this.models.getModels(MAGPIE_PROVIDER_ID).length,
      ...(this.magpieCatalogError ? { catalogError: this.magpieCatalogError } : {}),
    };
  }
  connectMagpie(baseUrl: string, key = '', signal?: AbortSignal) {
    return this.trackConnectionWork(this.connectMagpieOperation(baseUrl, key, signal));
  }
  private async connectMagpieOperation(baseUrl: string, key: string, parentSignal?: AbortSignal) {
    const operation = this.startConnectionOperation(MAGPIE_PROVIDER_ID);
    const signal = parentSignal
      ? AbortSignal.any([operation.controller.signal, parentSignal]) : operation.controller.signal;
    const credential = await verifyMagpieConnection(baseUrl, key, signal);
    await this.saveCredential(MAGPIE_PROVIDER_ID, credential, operation.generation, signal);
    return this.status();
  }
  refreshMagpie() {
    return this.trackConnectionWork(this.refreshMagpieOperation());
  }
  private async refreshMagpieOperation() {
    if (this.closed) throw new AppError('Dailybot 正在关闭，请稍后重试');
    await this.refreshCatalog();
    return this.status();
  }
  private async freeStatus(): Promise<{ available: boolean; status: ConnectionStatus }> {
    const available = this.freeGatewayUrl !== undefined;
    const stored = available && (await this.storedCredentials()).some(info => info.providerId === FREE_PROVIDER_ID);
    if (!stored) return { available, status: 'disconnected' };
    return { available, status: this.health.needsReauth(FREE_PROVIDER_ID) ? 'needs_reauth' : 'connected' };
  }
  private requireFreeGateway(): string {
    if (!this.freeGatewayUrl) throw new AppError(FREE_NOT_OPEN, 404);
    return this.freeGatewayUrl;
  }
  private async freeToken(): Promise<string | undefined> {
    const credential = await this.credentials.read(FREE_PROVIDER_ID);
    return credential?.type === 'api_key' ? credential.key : undefined;
  }
  /** The device name comes from this Mac, never from the browser. */
  async redeemFree(code: string, deviceName = hostname().trim().slice(0, DEVICE_NAME_MAX_LENGTH) || FREE_DEVICE_FALLBACK) {
    const gatewayUrl = this.requireFreeGateway();
    const reply = await callGateway(gatewayUrl, '/v1/devices/redeem', { method: 'POST', body: { code, deviceName } });
    if (reply.kind === 'error' && reply.errorType === 'invite_invalid') throw new AppError(FREE_INVITE_INVALID, 400);
    const token = reply.kind === 'ok' ? tokenOf(reply.body) : undefined;
    if (!token) throw new AppError(FREE_UNREACHABLE, 503);
    await this.credentials.modify(FREE_PROVIDER_ID, async () => ({ type: 'api_key', key: token }));
    await this.connectionChanged(FREE_PROVIDER_ID);
    return this.status();
  }
  async freeUsage(): Promise<FreeUsageView> {
    const gatewayUrl = this.requireFreeGateway();
    const token = await this.freeToken();
    if (!token) return { available: false, message: FREE_NOT_CONNECTED };
    const reply = await callGateway(gatewayUrl, '/v1/usage', { method: 'GET', token });
    if (reply.kind === 'error' && reply.errorType && DEVICE_AUTH_ERRORS.has(reply.errorType)) {
      this.health.markNeedsReauth(FREE_PROVIDER_ID, new Date());
    }
    const usage = reply.kind === 'ok' ? usageOf(reply.body) : undefined;
    // A stale count would pass for today's quota, so an unreadable reply shows no number at all.
    return usage ? { available: true, ...usage } : { available: false, message: FREE_USAGE_UNAVAILABLE };
  }
  async disconnectFree() {
    const gatewayUrl = this.requireFreeGateway();
    const token = await this.freeToken();
    // Revocation is a courtesy to the gateway; the local credential is removed whatever it answers.
    if (token) await callGateway(gatewayUrl, '/v1/devices/self/revoke', { method: 'POST', token });
    await this.models.logout(FREE_PROVIDER_ID);
    await this.connectionChanged(FREE_PROVIDER_ID);
    return this.status();
  }
  async updateBudget(input: unknown) { updateBudgetSettings(this.store, input); return this.status(); }
  async updateContext(input: unknown) { updateContextSettings(this.store, input); return this.status(); }
  requireProvider(providerId: string): Provider {
    const provider = this.rawProviders.get(providerId);
    if (!provider || RESERVED_PROVIDERS.has(providerId)) throw new AppError(PROVIDER_MISSING, 404);
    return provider;
  }
  private async connectionChanged(providerId: string) {
    this.health.clearProvider(providerId);
    await this.refreshCatalog();
  }
  private startConnectionOperation(providerId: string) {
    if (this.closed) throw new AppError(API_KEY_NOT_SAVED);
    this.connectionOperations.get(providerId)?.controller.abort();
    const operation = { generation: ++this.connectionGeneration, controller: new AbortController() };
    this.connectionOperations.set(providerId, operation);
    return operation;
  }
  private requireCurrentOperation(providerId: string, generation: number, signal: AbortSignal) {
    if (this.closed || signal.aborted || this.connectionOperations.get(providerId)?.generation !== generation) {
      throw new AppError(API_KEY_NOT_SAVED);
    }
  }
  private async saveCredential(providerId: string, credential: Credential, generation: number, signal: AbortSignal) {
    const guard = () => this.requireCurrentOperation(providerId, generation, signal);
    await this.credentials.modify(providerId, async () => {
      guard();
      return credential;
    }, { signal, beforeCommit: guard });
    // A dispatched rename is a commit, even if cancellation arrives while the filesystem completes it.
    // A newer connection owns health and routing; the older commit must not clear its state.
    if (this.connectionOperations.get(providerId)?.generation === generation) await this.connectionChanged(providerId);
  }
  private trackConnectionWork<T>(work: Promise<T>): Promise<T> {
    this.connectionWork.add(work);
    const settled = () => { this.connectionWork.delete(work); };
    void work.then(settled, settled);
    return work;
  }
  async beginLogin(providerId: string) {
    const provider = this.requireProvider(providerId);
    if (this.login.status === 'pending') throw new AppError(LOGIN_BUSY, 409);
    if (!provider.auth.oauth) throw new AppError(OAUTH_UNSUPPORTED);
    const operation = this.startConnectionOperation(providerId);
    const { controller } = operation;
    this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), LOGIN_TIMEOUT_MS);
    timeout.unref();
    this.login = { status: 'pending', providerId, message: `正在准备 ${provider.name} 授权页面` };
    const interaction: AuthInteraction = {
      signal: controller.signal,
      notify: event => {
        if (event.type === 'auth_url') {
          const url = new URL(event.url);
          if (url.protocol !== 'https:') throw new Error('Unexpected authorization destination');
          this.login = {
            status: 'pending',
            providerId,
            url: event.url,
            host: url.hostname,
            message: `请在浏览器完成登录并允许 Dailybot 使用 ${provider.name}`,
          };
        } else if (event.type === 'progress') this.login.message = `正在完成 ${provider.name} 授权`;
      },
      prompt: prompt => new Promise<string>((resolve, reject) => {
        this.manual = resolve;
        const signal = prompt.signal ?? controller.signal;
        signal?.addEventListener('abort', () => { this.manual = undefined; reject(new Error('Login cancelled')); }, { once: true });
      }),
    };
    const options = { agentName: 'Dailybot', getDeviceId: () => this.store.get<string>('settings', 'host-id')! };
    const session = createCredentialSession(provider);
    this.loginWork = session.login(providerId, 'oauth', interaction, options)
      .then(async credential => {
        await this.saveCredential(providerId, credential, operation.generation, controller.signal);
        this.login = { status: 'connected', providerId, message: `${provider.name} 已授权` };
      })
      .catch(error => {
        // Expose only known transport/status classifications, never OAuth response bodies or tokens.
        const causes: { code?: string }[] = error?.cause?.errors ?? [];
        const codes = [error?.code, error?.cause?.code, ...causes.map(cause => cause.code)]
          .filter((code: unknown): code is string => typeof code === 'string' && NETWORK_CODES.test(code));
        const status = typeof error?.message === 'string' ? error.message.match(/token request failed \((\d{3})\)/u)?.[1] : undefined;
        const detail = codes.length ? `（${codes.join(', ')}）` : status ? `（HTTP ${status}）` : '';
        this.login = { status: 'failed', providerId, message: `${provider.name} 授权未完成${detail}。请检查网络连接后重试。` };
      })
      .finally(() => { clearTimeout(timeout); this.manual = undefined; });
    return this.status();
  }
  saveApiKey(providerId: string, key: string, options?: { verify?: boolean; signal?: AbortSignal }) {
    return this.trackConnectionWork(this.saveApiKeyOperation(providerId, key, options));
  }
  private async saveApiKeyOperation(providerId: string, key: string, options?: { verify?: boolean; signal?: AbortSignal }) {
    const provider = this.requireProvider(providerId);
    if (providerId === MAGPIE_PROVIDER_ID) throw new AppError('请使用 Magpie 网关连接表单');
    const operation = this.startConnectionOperation(providerId);
    const signal = options?.signal
      ? AbortSignal.any([operation.controller.signal, options.signal])
      : operation.controller.signal;
    const trimmed = key.trim();
    try {
      this.requireCurrentOperation(providerId, operation.generation, signal);
      const credential = options?.verify
        ? await verifyApiKey(provider, trimmed, signal)
        : await createCredentialSession(provider).login(providerId, 'api_key', {
          signal,
          notify: () => {},
          prompt: async () => trimmed,
        });
      await this.saveCredential(providerId, credential, operation.generation, signal);
    } catch (error) {
      if (error instanceof ApiKeyVerificationError) throw error;
      if (options?.verify) throw new ApiKeyVerificationError(signal.aborted ? 'network' : 'other');
      // The provider error may quote the key, so it is dropped here rather than surfaced.
      throw new AppError(API_KEY_NOT_SAVED);
    }
    return this.status();
  }
  disconnect(providerId: string) {
    return this.trackConnectionWork(this.disconnectOperation(providerId));
  }
  private async disconnectOperation(providerId: string) {
    this.requireProvider(providerId);
    this.startConnectionOperation(providerId);
    await this.models.logout(providerId);
    await this.connectionChanged(providerId);
    return this.status();
  }
  private requireOwnLogin(providerId: string) {
    this.requireProvider(providerId);
    if (this.login.status === 'pending' && this.login.providerId !== providerId) throw new AppError(LOGIN_OTHER_PROVIDER, 409);
  }
  manualCallback(providerId: string, value: string) {
    this.requireOwnLogin(providerId);
    if (!this.manual) throw new AppError(NO_PENDING_CALLBACK, 409);
    this.manual(value);
  }
  async cancelLogin(providerId: string) {
    this.requireOwnLogin(providerId);
    this.controller?.abort();
    await this.loginWork;
    return this.status();
  }
  async close() {
    this.closed = true;
    this.controller?.abort();
    for (const operation of this.connectionOperations.values()) operation.controller.abort();
    await Promise.allSettled([this.loginWork, ...this.connectionWork]);
  }
}
