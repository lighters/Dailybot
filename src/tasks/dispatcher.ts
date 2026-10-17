import { setTimeout as delay } from 'node:timers/promises';
import { TaskService } from './service.js';
import type { PiAdapter, TestHooks } from '../runtime/pi-adapter.js';
import { ProductStore } from '../storage/product-store.js';

export class Dispatcher {
  private pending = new Map<string, Promise<void>>(); private closing = false;
  private timer: ReturnType<typeof setInterval>;
  constructor(private tasks: TaskService, private runtime: PiAdapter, private store: ProductStore, private hooks: TestHooks) {
    this.timer = setInterval(() => this.tick(), 75); this.timer.unref();
    this.tick();
  }
  lastTickAt: Date | null = null;
  tick() {
    this.lastTickAt = new Date();
    if (this.closing) return;
    for (const task of this.tasks.active()) {
      if (this.pending.has(task.taskId)) continue;
      const work = this.process(task.taskId).finally(() => this.pending.delete(task.taskId));
      this.pending.set(task.taskId, work);
    }
  }
  private async process(id: string) {
    let task = this.tasks.get(id);
    if (task.status === 'cancelled') return;
    this.tasks.patch(id, { status: 'running', phase: 'Pi Durable 执行中', error: undefined });
    task = this.tasks.get(id);
    try {
      const result = await this.runtime.run(task);
      if (this.closing) return;
      await this.hooks.beforeProjection?.(id);
      if (this.tasks.get(id).status === 'cancelled') return;
      this.tasks.patch(id, { conversationId: result.conversationId });
      this.tasks.finish(id, result.status, result.response || undefined, result.error || undefined);
    } catch (error) {
      if (this.closing || this.tasks.get(id).status === 'cancelled') return;
      // Leave admission/projection interruptions pending so stable IDs can repair them.
      this.tasks.patch(id, { phase: '等待恢复重试', error: error instanceof Error ? error.message : '恢复异常' });
    }
  }
  async wait(id: string, timeoutMs = 12000) {
    this.tick();
    const task = this.tasks.get(id);
    if (!['queued', 'running'].includes(task.status)) return task;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      return await this.tasks.waitForSettled(id, signal);
    } catch (err) {
      if (signal.aborted) {
        throw new Error('任务等待超时');
      }
      throw err;
    }
  }
  async cancel(id: string) {
    const t = this.tasks.get(id); if (!['queued', 'running'].includes(t.status) && !t.cancellationPending) return;
    this.tasks.requestCancel(id);
    await this.hooks.afterCancelIntent?.(id);
    await Promise.all(this.tasks.children(id).map(child => this.cancel(child.taskId)));
    await this.runtime.cancel(id);
    await this.pending.get(id);
    // If cancellation raced with conversation creation, cancel the new mapping as well.
    await this.runtime.cancel(id);
    this.tasks.settleCancel(id);
  }
  async close() { this.closing = true; clearInterval(this.timer); await this.runtime.close(); await Promise.allSettled(this.pending.values()); }
}
