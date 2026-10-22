import { WEB_READING_DEFAULT } from '../bots/capabilities.js';
import { randomUUID } from 'node:crypto';
import { AppError, HANDOFF_OBJECTIVE_MAX, taskDelegations, text, type TaskRecord, type BotMemory } from '../contracts/domain.js';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from '../bots/service.js';
import { namedDelegation } from '../bots/delegation-intent.js';
import { TaskService } from './service.js';
import type { ModelRoute } from '../models/routing/policy.js';
import { SUMMARY_RESERVED_REQUESTS, familyCalls } from '../runtime/budget.js';
import { frozenMemory } from '../contracts/memory.js';
import { handoffSkills } from '../skills/service.js';
import type { BotCapabilityService } from '../bots/capabilities.js';

/** Enough of an earlier assistant's answer for the next one to build on; the main assistant sees it in full. */
const PRIOR_RESULT_MAX = 6000;

function priorResult(child: TaskRecord): NonNullable<TaskRecord['priorDelegations']>[number] {
  const result = { botName: child.botSnapshot.name, status: child.status };
  if (!child.response) return result;
  const characters = Array.from(child.response);
  return characters.length > PRIOR_RESULT_MAX
    ? { ...result, response: characters.slice(0, PRIOR_RESULT_MAX).join(''), truncated: true }
    : { ...result, response: child.response };
}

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
    const objective = text(args.objective, '交接任务', HANDOFF_OBJECTIVE_MAX);
    // Cancellation must block even a saved replay. Target configuration checks belong only to first admission.
    this.parent(parentTaskId);
    // One key per named assistant: a replay after a crash finds each saved child instead of handing off again.
    const admitted = this.store.once(`handoff:${parentTaskId}:${botId}`, JSON.stringify({ botId, objective }), () => {
      const parent = this.parent(parentTaskId);
      const selected = namedDelegation(parent);
      if (!selected) throw new AppError('本次消息未明确授权交给专业 Bot', 403);
      if ('question' in selected) throw new AppError(selected.question, 409);
      const index = selected.targets.findIndex(target => target.candidate.botId === botId);
      if (index < 0) throw new AppError('Bot 标识与用户指定的名称不一致', 403);
      const children = this.children(parentTaskId);
      // Written before the per-assistant key existed (or under it after a lost request row): never hand off twice.
      const saved = children.find(child => child.botId === botId);
      if (saved) return saved;
      const earlier = selected.targets.slice(0, index)
        .flatMap(target => children.filter(child => child.botId === target.candidate.botId));
      if (earlier.length !== index) throw new AppError('请按用户点名的顺序逐个交办', 409);
      if (earlier.some(child => ['queued', 'running'].includes(child.status))) {
        throw new AppError('上一个助手还没完成，完成后再交给下一个', 409);
      }
      const selection = selected.targets[index];
      if (botId === parent.botId) throw new AppError('主助手不能把任务交给自己', 403);
      const target = this.bots.get(botId);
      if (target.ownerId !== parent.botSnapshot.ownerId) throw new AppError('目标 Bot 不属于当前用户', 403);
      if (target.status !== 'active') throw new AppError('目标 Bot 已归档或正在归档', 409);
      if (target.profileVersion !== selection.candidate.profileVersion || target.name !== selection.candidate.name) {
        throw new AppError('目标 Bot 版本已更新，请重新发起任务', 409);
      }
      // The next assistant needs at least one request, and the main assistant one more to reply.
      if (parent.maxRequests - familyCalls(this.store, parent) < 1 + SUMMARY_RESERVED_REQUESTS) {
        throw new AppError('这次请求的模型调用预算不够再交给一个助手', 409);
      }
      const now = new Date().toISOString(), taskId = randomUUID();
      // Only the specialist's own skills that the user allowed in handoffs; frozen like its memories.
      const skills = handoffSkills(this.store, botId);
      const caps = this.capabilities
        ? this.capabilities.get(botId)
        : (this.store.get<{ web?: boolean }>('bot-capability', botId) ?? {
            web: WEB_READING_DEFAULT,
          });
      const capabilities = { web: Boolean(caps.web) };
      const child: TaskRecord = {
        taskId, runId: taskId, botId, revision: 1, prompt: selection.objective, botSnapshot: structuredClone(target),
        status: 'queued', phase: '等待专业 Bot 执行', origin: 'delegation', parentTaskId,
        history: [], routineContext: [], delegationContext: [],
        libraryContext: structuredClone(parent.libraryContext ?? []),
        librarySnapshot: structuredClone(parent.librarySnapshot ?? []),
        // The specialist works with its own confirmed memories, never with the main assistant's.
        memoryContext: this.store.listWhere<BotMemory>('bot-memory', { botId }).map(frozenMemory),
        capabilities,
        ...(skills.length ? { skillSnapshot: skills } : {}),
        ...(earlier.length ? { priorDelegations: earlier.map(priorResult) } : {}),
        maxRequests: parent.maxRequests, delayMs: parent.delayMs, createdAt: now, updatedAt: now,
      };
      const route = this.routeModel?.(child);
      if (route) child.modelRoute = route;
      else if (parent.model) child.model = structuredClone(parent.model);
      this.store.put('task', taskId, child);
      this.store.message(botId, 'user', selection.objective, taskId);
      this.store.db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(taskId, taskId, 'pending');
      const delegations = [...taskDelegations(parent), { childTaskId: taskId, botId, botName: target.name }];
      // delegationResult keeps the first receipt for a rollback to a version that reads only that field.
      const plannedDelegations = parent.plannedDelegations
        ?? selected.targets.map(({ candidate }) => ({ botId: candidate.botId, botName: candidate.name }));
      this.tasks.patch(parentTaskId, {
        delegations, delegationResult: delegations[0], plannedDelegations, phase: `交给${target.name}执行`,
      });
      return child;
    });
    return this.tasks.get(admitted.taskId);
  }

  children(parentTaskId: string): TaskRecord[] {
    this.tasks.get(parentTaskId);
    return this.tasks.children(parentTaskId).filter(task => task.origin === 'delegation');
  }
}
