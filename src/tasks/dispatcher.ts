import { SchedulerWake } from '../app/scheduler-wake.js';
import { TaskService } from './service.js';
import type { TestHooks } from '../runtime/pi-adapter.js';
import type { RuntimePort } from '../runtime/port.js';
import type { ProductStore } from '../storage/product-store.js';
import type { TaskRecord } from '../contracts/domain.js';

export const RECOVERY_RETRY_BASE_MS = 1000;
export const RECOVERY_RETRY_MAX_MS = 60000;
const RECOVERY_CONCURRENCY = 1;
const RECOVERY_MESSAGES = {
  runtime: '执行暂时中断，正在等待恢复重试',
  projection: '结果保存暂时中断，正在等待恢复重试',
};

export class Dispatcher {
  private pending = new Map<string, Promise<void>>();
  private replacing = new Map<string, Promise<void>>();
  private recovering = new Set<string>();
  private failures = new Map<string, unknown>();
  private failureListeners = new Set<(id: string, error: unknown) => void>();
  private closing = false;
  private wake = new SchedulerWake(() => this.tick());
  private unsubscribe: () => void;
  get nextWakeAt() { return this.wake.nextWakeAt; }
  constructor(
    private tasks: TaskService,
    private runtime: RuntimePort,
    store: ProductStore,
    private hooks: TestHooks,
    private now: () => Date = () => new Date(),
  ) {
    this.unsubscribe = store.onEvent(events => {
      // All admissions (including delegated work) persist a queued task with their outbox in one transaction.
      if (events.some(event => event.type === 'task.updated' && (event.data.status === 'queued' || event.data.status === 'cancelled'))) {
        this.wake.at();
      }
    });
    try {
      this.tick();
    } catch (error) {
      this.unsubscribe();
      this.wake.close();
      throw error;
    }
  }
  lastTickAt: Date | null = null;
  hasRecoveryFailure(): boolean {
    return this.failures.size > 0;
  }
  tick() {
    if (this.closing) return;
    this.lastTickAt = new Date();
    this.wake.reset();
    const now = this.now().getTime();
    let nextRetry = Infinity;
    for (const task of this.tasks.active()) {
      if (task.waitingForStop || task.cancellationPending || this.pending.has(task.taskId) || this.failures.has(task.taskId)) continue;
      if (task.recoveryRetry) {
        const due = Date.parse(task.recoveryRetry.nextAttemptAt);
        if (due > now) {
          nextRetry = Math.min(nextRetry, due);
          continue;
        }
        if (this.hasActiveDescendant(task.taskId)) continue;
        const repairing = [...this.recovering].filter(id => !this.hasActiveDescendant(id));
        if (repairing.length >= RECOVERY_CONCURRENCY) continue;
        this.recovering.add(task.taskId);
      }
      const work = this.process(task.taskId).catch(error => {
        // A failed recovery write is not a persisted backoff. Stop this task and expose the failure to callers.
        const failure = new Error('任务恢复状态保存失败', { cause: error });
        this.failures.set(task.taskId, failure);
        for (const listener of this.failureListeners) listener(task.taskId, failure);
      }).finally(() => {
        this.pending.delete(task.taskId);
        this.recovering.delete(task.taskId);
        // A new backoff may have been persisted, or a parent/other repair may now be runnable.
        this.wake.at();
      });
      this.pending.set(task.taskId, work);
    }
    if (Number.isFinite(nextRetry)) this.wake.at(Date.now() + nextRetry - this.now().getTime());
  }
  private hasActiveDescendant(id: string): boolean {
    return this.tasks.children(id).some(child => {
      if (child.status === 'cancelled' || child.cancellationPending) return false;
      return ['queued', 'running'].includes(child.status) || this.hasActiveDescendant(child.taskId);
    });
  }
  private async process(id: string) {
    let stage: NonNullable<TaskRecord['recoveryRetry']>['stage'] = 'runtime';
    try {
      let task = this.tasks.get(id);
      if (task.status === 'cancelled' || task.cancellationPending) return;
      this.tasks.patch(id, { status: 'running', phase: 'Pi Durable 执行中', error: undefined });
      task = this.tasks.get(id);
      const result = await this.runtime.run(task);
      stage = 'projection';
      if (this.closing) return;
      await this.hooks.beforeProjection?.(id);
      if (this.closing) return;
      task = this.tasks.get(id);
      if (task.status === 'cancelled' || task.cancellationPending) return;
      this.tasks.patch(id, { conversationId: result.conversationId });
      this.tasks.finish(id, result.status, result.response || undefined, result.error || undefined);
    } catch {
      if (this.closing) return;
      const task = this.tasks.get(id);
      if (!['queued', 'running'].includes(task.status) || task.cancellationPending) return;
      const attempt = (task.recoveryRetry?.attempt ?? 0) + 1;
      const delay = Math.min(RECOVERY_RETRY_MAX_MS, RECOVERY_RETRY_BASE_MS * 2 ** (attempt - 1));
      this.tasks.patch(id, {
        phase: '等待恢复重试',
        error: RECOVERY_MESSAGES[stage],
        recoveryRetry: { attempt, nextAttemptAt: new Date(this.now().getTime() + delay).toISOString(), stage },
      });
    }
  }
  async wait(id: string, timeoutMs = 12000) {
    this.tick();
    const task = this.tasks.get(id);
    if (!['queued', 'running'].includes(task.status)) return task;
    if (this.failures.has(id)) throw this.failures.get(id);
    const controller = new AbortController();
    // The background dispatcher is unref'ed. An explicit wait in a CLI without an HTTP server
    // must keep Node alive until the next tick can dispatch a child, or this deadline expires.
    const signal = controller.signal;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let listener: (failedId: string, error: unknown) => void = () => {};
    const failure = new Promise<never>((_resolve, reject) => {
      listener = (failedId, error) => { if (failedId === id) reject(error); };
      this.failureListeners.add(listener);
    });
    try {
      return await Promise.race([this.tasks.waitForSettled(id, signal), failure]);
    } catch (err) {
      if (signal.aborted) throw new Error('任务等待超时');
      throw err;
    } finally {
      clearTimeout(timeout);
      this.failureListeners.delete(listener);
      controller.abort();
    }
  }
  /** Acknowledge the durable request immediately, but never release its replacement before abort settles. */
  stopForCorrection(id: string) {
    if (this.replacing.has(id) || !this.tasks.get(id).cancellationPending) return;
    const work = this.cancel(id).catch(error => {
      if (this.closing) return;
      // Startup will retry pending cancellation. Refuse to start a second run on an uncertain stop.
      this.failures.set(id, error);
      const nextId = this.tasks.get(id).supersededBy;
      if (nextId && this.tasks.get(nextId).status === 'queued') {
        this.tasks.finish(nextId, 'failed', undefined, '未能确认原任务已停止，修改未执行。请检查任务状态。');
      }
    }).finally(() => this.replacing.delete(id));
    this.replacing.set(id, work);
  }
  async cancel(id: string) {
    const t = this.tasks.get(id);
    if (!['queued', 'running'].includes(t.status) && !t.cancellationPending) return;
    if (!t.cancellationPending) this.tasks.requestCancel(id);
    await this.hooks.afterCancelIntent?.(id);
    await Promise.all(this.tasks.children(id).map(child => this.cancel(child.taskId)));
    await this.runtime.cancel(id);
    await this.pending.get(id);
    // If cancellation raced with conversation creation, cancel the new mapping as well.
    await this.runtime.cancel(id);
    this.tasks.settleCancel(id);
    this.failures.delete(id);
  }
  /** Stop admissions before the host starts asynchronous connector and model shutdown. */
  stop() {
    this.closing = true;
    this.unsubscribe();
    this.wake.close();
  }
  async close() {
    this.stop();
    await this.runtime.close();
    await Promise.allSettled(this.pending.values());
    await Promise.allSettled(this.replacing.values());
    if (this.failures.size) throw this.failures.values().next().value;
  }
}
