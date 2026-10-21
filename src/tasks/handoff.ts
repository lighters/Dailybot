import { WEB_READING_DEFAULT } from '../bots/capabilities.js';
import { randomUUID } from 'node:crypto';
import { AppError, text, type TaskRecord, type BotMemory } from '../contracts/domain.js';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from '../bots/service.js';
import { namedDelegation } from '../bots/delegation-intent.js';
import { TaskService } from './service.js';
import type { ModelRoute } from '../models/routing/policy.js';
import type { BotCapabilityService } from '../bots/capabilities.js';

export class HandoffService {
  constructor(
    private store: ProductStore,
    private tasks: TaskService,
    private bots: BotService,
    private capabilities?: BotCapabilityService,
    private routeModel?: (task: TaskRecord) => ModelRoute | undefined
  ) {}

  private parent(taskId: string): TaskRecord {
    const parent = this.tasks.get(taskId);
    if (!['queued', 'running'].includes(parent.status) || parent.cancellationPending) throw new AppError('主任务已停止，不能交接', 409);
    if ((parent.origin ?? 'chat') !== 'chat' || parent.parentTaskId || parent.routineExecution || parent.replyRetryOf) throw new AppError('只有用户当前聊天任务可以交接', 403);
    const source = this.bots.get(parent.botId);
    if (!parent.botSnapshot.isMain || parent.botSnapshot.botId !== parent.botId || !source.isMain || source.status !== 'active'
      || source.ownerId !== parent.botSnapshot.ownerId) throw new AppError('只有主助手可以交接任务', 403);
    return parent;
  }

  admit(parentTaskId: string, args: { botId: string; objective: string }): TaskRecord {
    const botId = text(args.botId, 'Bot 标识', 160);
    const objective = text(args.objective, '交接任务', 8000);
    // Cancellation must block even a saved replay. Target configuration checks belong only to first admission.
    this.parent(parentTaskId);
    const admitted = this.store.once(`handoff:${parentTaskId}`, JSON.stringify({ botId, objective }), () => {
      const parent = this.parent(parentTaskId);
      const selected = namedDelegation(parent);
      if (!selected) throw new AppError('本次消息未明确授权交给专业 Bot', 403);
      if ('question' in selected) throw new AppError(selected.question, 409);
      if (selected.candidate.botId !== botId) throw new AppError('Bot 标识与用户指定的名称不一致', 403);
      if (botId === parent.botId) throw new AppError('主助手不能把任务交给自己', 403);
      const target = this.bots.get(botId);
      if (target.ownerId !== parent.botSnapshot.ownerId) throw new AppError('目标 Bot 不属于当前用户', 403);
      if (target.status !== 'active') throw new AppError('目标 Bot 已归档或正在归档', 409);
      if (target.profileVersion !== selected.candidate.profileVersion || target.name !== selected.candidate.name) throw new AppError('目标 Bot 版本已更新，请重新发起任务', 409);
      if (parent.delegationResult || this.children(parentTaskId).length) throw new AppError('主任务已经交给一个 Bot', 409);
      const now = new Date().toISOString(), taskId = randomUUID();
      const caps = this.capabilities
        ? this.capabilities.get(botId)
        : (this.store.get<{ web?: boolean }>('bot-capability', botId) ?? {
            web: WEB_READING_DEFAULT,
          });
      const capabilities = { web: Boolean(caps.web) };
      const child: TaskRecord = {
        taskId, runId: taskId, botId, revision: 1, prompt: selected.objective, botSnapshot: structuredClone(target),
        status: 'queued', phase: '等待专业 Bot 执行', origin: 'delegation', parentTaskId,
        history: [], routineContext: [], delegationContext: [],
        libraryContext: structuredClone(parent.libraryContext ?? []),
        librarySnapshot: structuredClone(parent.librarySnapshot ?? []),
        // The specialist works with its own confirmed memories, never with the main assistant's.
        memoryContext: this.store.listWhere<BotMemory>('bot-memory', { botId })
          .map(m => ({ id: m.id, content: m.content, revision: m.revision })),
        capabilities,
        maxRequests: parent.maxRequests, delayMs: parent.delayMs, createdAt: now, updatedAt: now,
      };
      const route = this.routeModel?.(child);
      if (route) child.modelRoute = route;
      else if (parent.model) child.model = structuredClone(parent.model);
      this.store.put('task', taskId, child);
      this.store.message(botId, 'user', selected.objective, taskId);
      this.store.db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(taskId, taskId, 'pending');
      this.tasks.patch(parentTaskId, { delegationResult: { childTaskId: taskId, botId, botName: target.name }, phase: `交给${target.name}执行` });
      return child;
    });
    return this.tasks.get(admitted.taskId);
  }

  children(parentTaskId: string): TaskRecord[] {
    this.tasks.get(parentTaskId);
    return this.tasks.list().filter(task => task.parentTaskId === parentTaskId && task.origin === 'delegation');
  }
}
