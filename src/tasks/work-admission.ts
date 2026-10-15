import { randomUUID } from 'node:crypto';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from '../bots/service.js';
import { AppError, text, type TaskRecord } from '../contracts/domain.js';
import type { DelegationRequest } from '../contracts/work.js';

/** Admit a scoped child in one product transaction, before Dispatcher can observe its Outbox. */
export class ScopedTaskAdmission {
  constructor(private store: ProductStore, private bots: BotService, private delayMs: number) {}
  submit(request: DelegationRequest, prompt: string): TaskRecord {
    prompt = text(prompt, '委派消息', 8000);
    const key = `message:work-child:${request.delegationId}`;
    const fingerprint = JSON.stringify({ botId: request.botId, prompt });
    const task = this.store.once(key, fingerprint, () => {
      const bot = this.bots.get(request.botId);
      if (bot.status !== 'active' || bot.profileVersion !== request.roleVersion || bot.ownerId !== request.ownerId) throw new AppError('委派角色范围或版本已变更', 409);
      const taskId = randomUUID(); const now = new Date().toISOString();
      const record: TaskRecord = { taskId, runId: taskId, botId: bot.botId, prompt, revision: 1,
        botSnapshot: bot, history: [], status: 'queued', phase: '等待执行', maxRequests: request.maxRequests,
        delayMs: this.delayMs, createdAt: now, updatedAt: now };
      this.store.put('task', taskId, record);
      this.store.message(bot.botId, 'user', prompt, taskId);
      this.store.db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(taskId, taskId, 'pending');
      return record;
    });
    if (task.maxRequests !== request.maxRequests || task.history.length > 0) throw new AppError('子任务原子接收合同不符', 409);
    return task;
  }
}
