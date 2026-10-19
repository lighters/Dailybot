import { modelFetch, TransportError } from '../models/transport.js';
import { randomUUID } from 'node:crypto';
import {
  createAssistantMessageEventStream,
  createProvider,
  ModelsError,
  type Api,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type AuthResult,
  type Model,
  type Models,
  type Provider,
  type ProviderAuth,
  type ProviderHeaders,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { ProductStore } from '../storage/product-store.js';
import type { TaskRecord } from '../contracts/domain.js';
import { readBudgetSettings, readRuntimeSettings, todayLiveCalls } from '../models/budget-settings.js';
import { classifyFailure, type FallbackReason } from '../models/routing/failures.js';
import type { ModelHealth } from '../models/routing/health.js';
import { MAX_ROUTE_CANDIDATES, type RouteCandidate, type Tier } from '../models/routing/policy.js';

export const ROUTER_PROVIDER_ID = 'dailybot';
export const ROUTER_CONTEXT_WINDOW = 128_000;
export const ALL_CANDIDATES_FAILED_MESSAGE = '所有可用模型暂时不可用，请检查模型连接';
const ROUTER_PROVIDER_NAME = 'Dailybot';
const ROUTER_API = 'dailybot-router';
const ROUTER_TIERS: readonly Tier[] = ['strong', 'fast', 'economy'];
const REQUEST_TIMEOUT_MS = 90_000;
const REQUEST_MAX_TOKENS = 2048;
const HTTP_ERROR_MIN_STATUS = 400;
const CANCELLED_MESSAGE = '模型调用已取消';
const BUDGET_ERROR_PATTERN = /预算|上限|暂停/u;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const MAX_CAUSE_DEPTH = 4;
const TIMEOUT_ERROR_NAMES: ReadonlySet<string> = new Set(['TimeoutError', 'AbortError']);
const TIMEOUT_CODE = 'TIMEOUT';
const NETWORK_ERROR_CODE_PATTERN = /^(?:E[A-Z]+|UND_ERR_[A-Z_]+)$/u;
const ROUTER_MODELS: Model<Api>[] = ROUTER_TIERS.map(tier => ({
  id: tier,
  name: tier,
  api: ROUTER_API,
  provider: ROUTER_PROVIDER_ID,
  baseUrl: '',
  reasoning: true,
  input: ['text'],
  cost: ZERO_COST,
  contextWindow: ROUTER_CONTEXT_WINDOW,
  maxTokens: REQUEST_MAX_TOKENS,
}));
// Pi resolves provider auth before every request; each candidate's real auth is resolved inside the router.
const ROUTER_AUTH: ProviderAuth = { apiKey: { name: ROUTER_PROVIDER_NAME, resolve: async () => ({ auth: {} }) } };

export interface AttemptMeta { modelId: string; tier: Tier; attempt: number }
interface RouterDeps { raw: ReadonlyMap<string, Provider>; models: Models; health: ModelHealth }
type RoutedFallback = NonNullable<TaskRecord['modelUsage']>['fallbacks'][number];
type AttemptOutcome = { type: 'done' | 'error' } | { type: 'fallback'; reason: FallbackReason };
interface MeteredRequest {
  model: Model<Api>;
  input: TaskRecord;
  transcript: TranscriptContext;
  signal: AbortSignal;
  stream: AssistantMessageEventStream;
  // The reservation the request-level failure path settles when an error escapes an attempt.
  ledger: { callId?: string };
}
interface AttemptTarget {
  provider: Provider;
  model: Model<Api>;
  options: SimpleStreamOptions | undefined;
  prepare?: () => void;
  fallback: boolean;
  usage?: TaskRecord['modelUsage'];
}

export class RequestBudget {
  private active = 0;
  private chatQueue: (() => void)[] = [];
  private backgroundQueue: (() => void)[] = [];
  maxConcurrent = 0;

  constructor(
    private store: ProductStore,
    private hooks: {
      afterModelResponseHeaders?: (runId: string) => void | Promise<void>;
    } = {}
  ) {}

  private drain() {
    const limit = readRuntimeSettings(this.store).maxConcurrentRequests;
    while (
      this.active < limit &&
      (this.chatQueue.length > 0 || this.backgroundQueue.length > 0)
    ) {
      const next = this.chatQueue.shift() ?? this.backgroundQueue.shift();
      if (next) {
        this.active++;
        this.maxConcurrent = Math.max(this.maxConcurrent, this.active);
        next();
      }
    }
  }

  async acquire(priority: 'chat' | 'background' = 'chat'): Promise<() => void> {
    const limit = readRuntimeSettings(this.store).maxConcurrentRequests;
    if (
      this.active < limit &&
      this.chatQueue.length === 0 &&
      this.backgroundQueue.length === 0
    ) {
      this.active++;
      this.maxConcurrent = Math.max(this.maxConcurrent, this.active);
      return () => {
        this.active--;
        this.drain();
      };
    }

    await new Promise<void>(resolve => {
      if (priority === 'chat') {
        this.chatQueue.push(resolve);
      } else {
        this.backgroundQueue.push(resolve);
      }
      this.drain();
    });

    return () => {
      this.active--;
      this.drain();
    };
  }
  reserve(runId: string, provider = 'faux', meta?: AttemptMeta) {
    return this.store.transaction(() => {
      const task = this.store.get<TaskRecord>('task', runId);
      if (!task) throw new Error('Unknown run');
      if (task.status === 'cancelled') throw new Error('任务已取消，不再发起模型请求');
      if (this.store.calls(runId) >= task.maxRequests) throw new Error('模型调用预算已用完');
      const parent = task.parentTaskId ? this.store.get<TaskRecord>('task', task.parentTaskId) : task;
      if (!parent || parent.parentTaskId || parent.status === 'cancelled' || (task.parentTaskId && !['queued','running'].includes(parent.status))) throw new Error('主任务已结束，不再发起专业 Bot 请求');
      const parentId = parent.taskId ?? runId;
      const children = this.store.listWhere<TaskRecord>('task', { parentTaskId: parentId });
      const family = [...new Set([parent.runId ?? runId, ...children.map(t => t.runId)])];
      if (family.reduce((count, id) => count + this.store.calls(id), 0) >= parent.maxRequests) throw new Error('主助手与专业 Bot 的共享模型调用预算已用完');
      const budget = readBudgetSettings(this.store);
      const now = new Date();
      if (provider !== 'faux' && todayLiveCalls(this.store, now.getTime()) >= budget.dailyLiveRequests) {
        throw new Error(budget.dailyLiveRequests === 0 ? '真实模型请求已暂停，请调整每日预算' : `已达到今日 ${budget.dailyLiveRequests} 次真实模型请求上限（北京时间）`);
      }
      const id = randomUUID();
      this.store.db
        .prepare('INSERT INTO calls(id,run_id,status,usage,created_at,provider,model_id,tier,attempt) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, runId, 'reserved', null, now.toISOString(), provider, meta?.modelId ?? null, meta?.tier ?? null, meta?.attempt ?? null);
      return id;
    });
  }
  wrap(provider: Provider, prepare: () => void): Provider {
    return {
      ...provider,
      streamSimple: (model, transcript, options) =>
        this.metered(model, transcript, options, async request => {
          const callId = this.reserve(request.input.runId, model.provider);
          request.ledger.callId = callId;
          await this.attempt(request, callId, { provider, model, options, prepare, fallback: false });
        }),
    };
  }

  routerProvider(deps: RouterDeps): Provider {
    const route = (model: Model<Api>, transcript: TranscriptContext, options?: SimpleStreamOptions) =>
      this.metered(model, transcript, options, request => this.routeRequest(deps, request, options));
    return createProvider({
      id: ROUTER_PROVIDER_ID,
      name: ROUTER_PROVIDER_NAME,
      auth: ROUTER_AUTH,
      models: ROUTER_MODELS,
      api: { stream: route, streamSimple: route },
    });
  }

  private metered(
    model: Model<Api>,
    transcript: TranscriptContext,
    options: SimpleStreamOptions | undefined,
    body: (request: MeteredRequest) => Promise<void>
  ): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    void (async () => {
      let release: (() => void) | undefined;
      const ledger: { callId?: string } = {};
      let input: TaskRecord | undefined;
      try {
        input = payload(transcript, this.store);
        const priority =
          input.origin === 'routine' || input.origin === 'summary'
            ? 'background'
            : 'chat';
        release = await this.acquire(priority);
        if (options?.signal?.aborted) throw new Error(CANCELLED_MESSAGE);
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
        await body({ model, input, transcript, signal, stream, ledger });
      } catch (error) {
        const message = error instanceof Error ? error.message : '模拟执行失败';
        // An unresolvable run still gets its failure event, so the stream always ends.
        const task = input ? this.store.get<TaskRecord>('task', input.runId) : undefined;
        const kind = BUDGET_ERROR_PATTERN.test(message) ? 'budget' : 'timeout';
        if (task) this.store.put('task', task.runId, { ...task, modelFailure: { kind } });
        if (ledger.callId) this.store.db.prepare('UPDATE calls SET status=? WHERE id=?').run('error', ledger.callId);
        stream.push(failureEvent(model, message));
      } finally { release?.(); }
    })();
    return stream;
  }

  private async routeRequest(deps: RouterDeps, request: MeteredRequest, options: SimpleStreamOptions | undefined) {
    const route = request.input.modelRoute;
    if (!route) throw new Error('任务缺少模型路由');
    const fallbacks: RoutedFallback[] = [];
    for (const [attempt, candidate] of route.candidates.slice(0, MAX_ROUTE_CANDIDATES).entries()) {
      if (request.signal.aborted) throw new Error(CANCELLED_MESSAGE);
      const outcome = await this.tryCandidate(deps, request, options, { tier: route.tier, candidate, attempt, fallbacks });
      if (outcome.type !== 'fallback') return;
      fallbacks.push({ providerId: candidate.providerId, modelId: candidate.modelId, reason: outcome.reason });
    }
    request.stream.push(failureEvent(request.model, ALL_CANDIDATES_FAILED_MESSAGE));
  }

  private async tryCandidate(
    deps: RouterDeps,
    request: MeteredRequest,
    options: SimpleStreamOptions | undefined,
    step: { tier: Tier; candidate: RouteCandidate; attempt: number; fallbacks: readonly RoutedFallback[] }
  ): Promise<AttemptOutcome> {
    const { providerId, modelId, crossTier } = step.candidate;
    // Skipped candidates never reach a provider, so they reserve nothing.
    if (deps.health.needsReauth(providerId)) return { type: 'fallback', reason: 'auth' };
    const model = deps.models.getModel(providerId, modelId);
    const provider = deps.raw.get(providerId);
    if (!model || !provider) return { type: 'fallback', reason: 'model_unavailable' };
    request.ledger.callId = undefined;
    const callId = this.reserve(request.input.runId, providerId, { modelId, tier: step.tier, attempt: step.attempt });
    request.ledger.callId = callId;
    let resolution: AuthResult | undefined;
    try {
      resolution = await deps.models.getAuth(model, { apiKey: options?.apiKey, env: options?.env, signal: request.signal });
    } catch (error) {
      const reason = error instanceof ModelsError
        ? classifyFailure({ modelsErrorCode: error.code, transportCode: transportCauseCode(error.cause) })
        : undefined;
      if (!reason) throw error;
      return this.settleFallback(deps.health, callId, step.candidate, reason);
    }
    if (!resolution) return this.settleFallback(deps.health, callId, step.candidate, 'auth');
    const { requestModel, requestOptions } = applyResolvedAuth(model, resolution, options);
    const usage = { providerId, modelId, tier: step.tier, crossTier, fallbacks: [...step.fallbacks] };
    const target = { provider, model: requestModel, options: requestOptions, fallback: true, usage };
    const outcome = await this.attempt(request, callId, target);
    // Health writes open their own transaction, so they run only after the attempt's settlement.
    if (outcome.type === 'fallback') deps.health.recordFailure(providerId, modelId, outcome.reason, new Date());
    if (outcome.type === 'done') deps.health.recordSuccess(providerId, modelId, new Date());
    return outcome;
  }

  private settleFallback(health: ModelHealth, callId: string, candidate: RouteCandidate, reason: FallbackReason): AttemptOutcome {
    this.store.db.prepare('UPDATE calls SET status=?,fallback_reason=? WHERE id=?').run('error', reason, callId);
    health.recordFailure(candidate.providerId, candidate.modelId, reason, new Date());
    return { type: 'fallback', reason };
  }

  private async attempt(request: MeteredRequest, callId: string, target: AttemptTarget): Promise<AttemptOutcome> {
    const { input, transcript, signal, stream } = request;
    target.prepare?.();
    let diagnostic: TaskRecord['modelFailure'];
    let status: number | undefined;
    const fetcher = modelFetch();
    const tracedFetch: typeof fetch = async (url, init) => {
      try {
        const response = await fetcher(url, init);
        // Only the status is kept for classification; error bodies may echo request details.
        if (response.status >= HTTP_ERROR_MIN_STATUS) status = response.status;
        await this.hooks.afterModelResponseHeaders?.(input.runId);
        return response;
      } catch (error) {
        const cause = error instanceof Error ? (error as Error & { cause?: { code?: string } }).cause : undefined;
        const code = error instanceof TransportError ? error.code : cause?.code;
        const safeCode = code && /^[A-Z0-9_]{1,40}$/u.test(code) ? code : 'CONNECTION_FAILED';
        diagnostic = { kind: signal.aborted ? 'timeout' : 'network', code: safeCode, stage: 'connect' };
        throw error;
      }
    };
    // SDK retries are disabled: every upstream attempt owns a durable reservation.
    const upstream = target.provider.streamSimple(target.model, transcript, {
      ...target.options,
      signal,
      transport: 'sse',
      maxTokens: REQUEST_MAX_TOKENS,
      reasoning: 'low',
      maxRetries: 0,
      ...(target.model.provider !== 'faux' ? { fetch: tracedFetch } : {}),
    });
    let observed = false;
    let heldStart: AssistantMessageEvent | undefined;
    let outcome: AttemptOutcome = { type: 'error' };
    for await (const event of upstream) {
      // Some adapters announce `start` before sending the HTTP request; holding it keeps a rejected request switchable.
      if (target.fallback && event.type === 'start' && !observed) {
        heldStart = event;
        continue;
      }
      if (event.type === 'done' || event.type === 'error') {
        const message = event.type === 'done' ? event.message : event.error;
        // Once any event has been forwarded, delivery may be uncertain; never replay or switch models.
        const reason = event.type === 'error' && target.fallback && !observed && !signal.aborted
          ? classifyFailure({ status, transportCode: diagnostic?.code, message: message.errorMessage })
          : undefined;
        this.store.db
          .prepare('UPDATE calls SET status=?,usage=?,fallback_reason=? WHERE id=?')
          .run(event.type, JSON.stringify(message.usage), reason ?? null, callId);
        const kind = signal.aborted ? 'timeout' : message.errorMessage === 'Connection error.' ? 'network' : 'provider';
        const streamFailure: TaskRecord['modelFailure'] = { kind, stage: observed ? 'stream' : 'connect' };
        const failure = event.type === 'error' ? diagnostic ?? streamFailure : undefined;
        const task = this.store.get<TaskRecord>('task', input.runId);
        const usage = event.type === 'done' && target.usage ? { modelUsage: target.usage } : {};
        if (task) this.store.put('task', input.runId, { ...task, modelFailure: failure, ...usage });
        if (failure) this.store.put('model-diagnostic', callId, { callId, runId: input.runId, ...failure });
        if (reason) return { type: 'fallback', reason };
        outcome = { type: event.type };
      }
      if (heldStart) stream.push(heldStart);
      heldStart = undefined;
      observed = true;
      stream.push(event);
    }
    if (heldStart) stream.push(heldStart);
    return outcome;
  }
}
// Pi wraps refresh and credential failures, so the transport error can sit a few causes deep.
function transportCauseCode(cause: unknown): string | undefined {
  let current = cause;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    if (current instanceof TransportError) return current.code;
    if (TIMEOUT_ERROR_NAMES.has(current.name)) return TIMEOUT_CODE;
    if ('code' in current && typeof current.code === 'string' && NETWORK_ERROR_CODE_PATTERN.test(current.code)) {
      return current.code;
    }
    current = current.cause;
  }
  return undefined;
}

/**
 * The model input is background JSON (no raw newlines) followed by the current request, so its first
 * paragraph identifies the run. Runs admitted before that layout stored the whole task as one JSON value.
 */
export function payload(transcript: TranscriptContext, store: ProductStore): TaskRecord {
  const user = [...transcript.messages].reverse().find(m => m.role === 'user');
  if (typeof user?.content !== 'string') throw new Error('Missing durable run payload');
  const background: unknown = JSON.parse(user.content.split('\n\n', 1)[0]);
  const runId = typeof background === 'object' && background !== null && 'runId' in background
    ? background.runId
    : undefined;
  if (typeof runId !== 'string') throw new Error('Missing durable run payload');
  const task = store.get<TaskRecord>('task', runId);
  if (!task) throw new Error('Missing durable run payload');
  return task;
}

/** Merges resolved auth into a request exactly as Pi's `Models.applyAuth` does, without a second resolution. */
export function applyResolvedAuth(
  model: Model<Api>,
  resolution: AuthResult,
  options: SimpleStreamOptions | undefined
): { requestModel: Model<Api>; requestOptions: SimpleStreamOptions } {
  const auth = resolution.auth;
  const apiKey = options?.apiKey ?? auth.apiKey;
  const headers = mergeHeaders(auth.headers, options?.headers);
  const env = resolution.env || options?.env ? { ...(resolution.env ?? {}), ...(options?.env ?? {}) } : undefined;
  const requestModel = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model;
  return { requestModel, requestOptions: { ...options, apiKey, headers, env } };
}

function mergeHeaders(base: ProviderHeaders | undefined, override: ProviderHeaders | undefined): ProviderHeaders | undefined {
  if (!base && !override) return undefined;
  const merged: ProviderHeaders = { ...base };
  for (const [name, value] of Object.entries(override ?? {})) {
    for (const existing of Object.keys(merged)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete merged[existing];
    }
    merged[name] = value;
  }
  return merged;
}

function failureEvent(model: Model<Api>, errorMessage: string): AssistantMessageEvent {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  return {
    type: 'error',
    reason: 'error',
    error: {
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: Date.now(),
      stopReason: 'error',
      errorMessage,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost },
    },
  };
}
