import { configureAuthTransport } from './transport.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createModels, type AuthInteraction, type Provider } from '@earendil-works/pi-ai';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { FileCredentials } from './credentials.js';
import { ProductStore } from '../storage/product-store.js';
import { AppError, type ModelSelection } from '../contracts/domain.js';
import {
  readBudgetSettings,
  readRuntimeSettings,
  todayLiveCalls,
  updateBudgetSettings,
} from './budget-settings.js';
import { readContextSettings, updateContextSettings } from '../bots/summary.js';
import type { RequestBudget } from '../runtime/budget.js';
export class ModelService {
  readonly credentials: FileCredentials;
  readonly models: ReturnType<typeof createModels>;
  readonly provider: Provider;
  /** Unwrapped providers for the router, which reserves budget per candidate attempt itself. */
  readonly rawProviders: ReadonlyMap<string, Provider>;
  private login: { status: 'idle' | 'pending' | 'connected' | 'failed'; url?: string; message?: string } = { status: 'idle' };
  private controller?: AbortController;
  private loginWork?: Promise<void>;
  private manual?: (value: string) => void;
  constructor(dir: string, private store: ProductStore, readonly budget: RequestBudget, testProviders: readonly Provider[] = []) {
    configureAuthTransport();
    this.credentials = new FileCredentials(join(dir, 'credentials.json'));
    this.models = createModels({ credentials: this.credentials, authContext: { env: async () => undefined, fileExists: async () => false } });
    const raw = new Map<string, Provider>();
    for (const provider of [...builtinProviders(), ...testProviders]) raw.set(provider.id, provider);
    // Direct registrations serve legacy tasks that name a real provider; they stay metered.
    for (const provider of raw.values()) this.models.setProvider(budget.wrap(provider, () => {}));
    this.rawProviders = raw;
    const openai = raw.get('openai');
    if (!openai) throw new Error('Pi 模型目录缺少 openai');
    this.provider = openai;
    if (!this.models.getModel('openai', 'gpt-6.1-sol')) throw new Error('Pi 模型目录缺少 gpt-6.1-sol');
    const selected = store.get<ModelSelection>('settings', 'model');
    if (selected?.mode === 'chatgpt' && selected.providerId === 'openai' && selected.modelId === 'gpt-6-astra') {
      store.put('settings', 'model', { ...selected, modelId: 'gpt-6.1-sol' });
    }
    if (!store.get('settings', 'host-id')) store.put('settings', 'host-id', randomUUID());
  }
  selection(): ModelSelection { return this.store.get<ModelSelection>('settings', 'model') ?? { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }; }
  async status() {
    const credential = await this.credentials.read('openai');
    const selected = this.selection();
    const budget = readBudgetSettings(this.store);
    const runtime = readRuntimeSettings(this.store);
    const context = readContextSettings(this.store);
    return {
      ...selected,
      defaultModelId: 'gpt-6.1-sol',
      connected: credential?.type === 'oauth',
      login: { ...this.login },
      budget,
      maxConcurrentRequests: runtime.maxConcurrentRequests,
      autoSummary: context.autoSummary,
      liveLimit: budget.dailyLiveRequests,
      liveUsed: todayLiveCalls(this.store),
      lifetimeLiveUsed: this.store.liveCalls(),
      catalog: this.provider.getModels().filter(m => /^gpt-(?:5|6)/u.test(m.id)).map(m => ({ id: m.id, name: m.name })),
    };
  }
  async updateBudget(input: unknown) { updateBudgetSettings(this.store, input); return this.status(); }
  async updateContext(input: unknown) { updateContextSettings(this.store, input); return this.status(); }
  async activate(modelId: string) {
    if (!(await this.credentials.read('openai'))) throw new AppError('请先完成 ChatGPT 授权', 409);
    if (!this.models.getModel('openai', modelId)) throw new AppError('所选模型不在 Pi 目录中');
    const selection: ModelSelection = { mode: 'chatgpt', providerId: 'openai', modelId };
    this.store.put('settings', 'model', selection); return this.status();
  }
  async simulation() { this.store.put('settings', 'model', { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }); return this.status(); }
  async beginLogin() {
    if (this.login.status === 'pending') return this.status();
    this.controller = new AbortController(); const controller = this.controller;
    const timeout = setTimeout(() => controller.abort(), 5 * 60_000); timeout.unref();
    this.login = { status: 'pending', message: '正在准备 ChatGPT 授权页面' };
    const interaction: AuthInteraction = {
      signal: controller.signal,
      notify: event => {
        if (event.type === 'auth_url') {
          const url = new URL(event.url);
          if (url.protocol !== 'https:' || url.hostname !== 'auth.openai.com') throw new Error('Unexpected authorization destination');
          this.login = { status: 'pending', url: event.url, message: '请在浏览器完成登录并允许 Dailybot 使用 ChatGPT 订阅' };
        } else if (event.type === 'progress') this.login.message = '正在完成 ChatGPT 授权';
      },
      prompt: prompt => new Promise<string>((resolve, reject) => {
        this.manual = resolve;
        const signal = prompt.signal ?? controller.signal;
        signal?.addEventListener('abort', () => { this.manual = undefined; reject(new Error('Login cancelled')); }, { once: true });
      }),
    };
    this.loginWork = this.models.login('openai', 'oauth', interaction, { agentName: 'Dailybot', getDeviceId: () => this.store.get<string>('settings', 'host-id')! })
      .then(() => { this.login = { status: 'connected', message: 'ChatGPT 已授权，请选择模型' }; })
      .catch(error => {
        // Expose only known transport/status classifications, never OAuth response bodies or tokens.
        const codes = [error?.code, error?.cause?.code, ...(error?.cause?.errors ?? []).map((e: { code?: string }) => e.code)]
          .filter((code: unknown): code is string => typeof code === 'string' && /^(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EADDRINUSE|EACCES|UND_ERR_CONNECT_TIMEOUT)$/u.test(code));
        const status = typeof error?.message === 'string' ? error.message.match(/token request failed \((\d{3})\)/u)?.[1] : undefined;
        this.login = { status: 'failed', message: `ChatGPT 授权未完成${codes.length ? `（${codes.join(', ')}）` : status ? `（HTTP ${status}）` : ''}。请检查网络连接后重试。` };
      })
      .finally(() => { clearTimeout(timeout); this.manual = undefined; });
    return this.status();
  }
  manualCallback(value: string) { if (!this.manual) throw new AppError('没有等待中的授权', 409); this.manual(value); }
  async cancelLogin() { this.controller?.abort(); await this.loginWork; return this.status(); }
  async close() { this.controller?.abort(); await this.loginWork; }
}
