import { modelFetch, TransportError } from '../models/transport.js';
import { randomUUID } from 'node:crypto';
import { createAssistantMessageEventStream, type Provider, type TranscriptContext } from '@earendil-works/pi-ai';
import { ProductStore } from '../storage/product-store.js';
import type { TaskRecord } from '../contracts/domain.js';
import { readBudgetSettings, readRuntimeSettings, todayLiveCalls } from '../models/budget-settings.js';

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
  reserve(runId: string, provider = 'faux') {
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
      this.store.db.prepare('INSERT INTO calls(id,run_id,status,usage,created_at,provider) VALUES(?,?,?,?,?,?)').run(id, runId, 'reserved', null, now.toISOString(), provider); return id;
    });
  }
  wrap(provider: Provider, prepare: () => void): Provider {
    return { ...provider, streamSimple: (model, transcript, options) => {
      const stream = createAssistantMessageEventStream();
      void (async () => {
        let release: (() => void) | undefined; let callId: string | undefined;
        try {
          const input = payload(transcript);
          const priority =
            input.origin === 'routine' || input.origin === 'summary'
              ? 'background'
              : 'chat';
          release = await this.acquire(priority);
          if (options?.signal?.aborted) throw new Error('模型调用已取消');
          const signal = options?.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000);
          for (let attempt = 0; attempt < 2; attempt++) {
            if (signal.aborted) throw new Error('模型调用已取消');
            callId = undefined;
            callId = this.reserve(input.runId, model.provider);
            prepare();
            let diagnostic: TaskRecord['modelFailure'];
            const fetcher = modelFetch();
            const tracedFetch: typeof fetch = async (input, init) => {
              try {
                const response = await fetcher(input, init);
                await this.hooks.afterModelResponseHeaders?.(payload(transcript).runId);
                return response;
              } catch (error) {
                const cause = error instanceof Error ? (error as Error & { cause?: { code?: string } }).cause : undefined;
                const code = error instanceof TransportError ? error.code : cause?.code;
                diagnostic = { kind: signal.aborted ? 'timeout' : 'network', code: code && /^[A-Z0-9_]{1,40}$/u.test(code) ? code : 'CONNECTION_FAILED', stage: 'connect' };
                throw error;
              }
            };
            // SDK retries are disabled: every upstream attempt owns a durable reservation.
            const upstream = provider.streamSimple(model, transcript, { ...options, signal, transport: 'sse', maxTokens: 2048, reasoning: 'low', maxRetries: 0, ...(model.provider !== 'faux' ? { fetch: tracedFetch } : {}) });
            let observed = false; let retry = false;
            for await (const event of upstream) {
              if (event.type === 'done' || event.type === 'error') {
                const message = event.type === 'done' ? event.message : event.error;
                this.store.db.prepare('UPDATE calls SET status=?,usage=? WHERE id=?').run(event.type, JSON.stringify(message.usage), callId);
                const failure = event.type === 'error' ? diagnostic ?? { kind: signal.aborted ? 'timeout' : message.errorMessage === 'Connection error.' ? 'network' : 'provider', stage: observed ? 'stream' : 'connect' } as TaskRecord['modelFailure'] : undefined;
                const task = this.store.get<TaskRecord>('task', input.runId);
                if (task) this.store.put('task', input.runId, { ...task, modelFailure: failure });
                if (failure) this.store.put('model-diagnostic', callId!, { callId, runId: input.runId, ...failure });
              }
              // Once streaming has started, delivery may be uncertain; never replay that attempt.
              if (event.type === 'error' && event.error.errorMessage === 'Connection error.' && !observed && attempt === 0 && !signal.aborted) {
                retry = true; break;
              }
              observed = true;
              stream.push(event);
            }
            if (!retry) break;
          }
        } catch (error) {
          const runId = payload(transcript).runId;
          const task = this.store.get<TaskRecord>('task', runId);
          if (task) this.store.put('task', runId, { ...task, modelFailure: { kind: /预算|上限|暂停/u.test(error instanceof Error ? error.message : '') ? 'budget' : 'timeout' } });
          if (callId) this.store.db.prepare('UPDATE calls SET status=? WHERE id=?').run('error', callId);
          stream.push({ type: 'error', reason: 'error', error: { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
            timestamp: Date.now(), stopReason: 'error', errorMessage: error instanceof Error ? error.message : '模拟执行失败',
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
        } finally { release?.(); }
      })();
      return stream;
    } };
  }
}
export function payload(transcript: TranscriptContext): TaskRecord {
  const user = [...transcript.messages].reverse().find(m => m.role === 'user');
  if (typeof user?.content !== 'string') throw new Error('Missing durable run payload');
  return JSON.parse(user.content) as TaskRecord;
}
