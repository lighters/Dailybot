import { WEB_READING_DEFAULT } from '../bots/capabilities.js';
import { randomUUID } from 'node:crypto';
import {
  AppError, HANDOFF_MATERIAL_MAX, HANDOFF_OBJECTIVE_MAX, isLiveTask, TRUNCATED_RESULT_NOTE, taskDelegations,
  text, type TaskRecord, type BotMemory, type SharedMemory,
} from '../contracts/domain.js';
import { modelAdmissionError } from '../contracts/model-availability.js';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from '../bots/service.js';
import { namedDelegation, type DelegationSelection } from '../bots/delegation-intent.js';
import { TaskService } from './service.js';
import type { ModelRoute } from '../models/routing/policy.js';
import { SUMMARY_RESERVED_REQUESTS, familyCalls } from '../runtime/budget.js';
import { SHARED_MEMORY_KIND, frozenMemories } from '../contracts/memory.js';
import { handoffSkills } from '../skills/service.js';
import type { BotCapabilityService } from '../bots/capabilities.js';
import { GROUP_KIND, type GroupChat } from '../contracts/group-chat.js';

/** Enough of an earlier assistant's answer for the next one to build on; the main assistant sees it in full. */
const PRIOR_RESULT_MAX = 6000;

/** Cut by character, so a surrogate pair is never split in half. */
function cutCharacters(value: string, max: number): { content: string; truncated?: true } {
  const characters = Array.from(value);
  return characters.length > max ? { content: characters.slice(0, max).join(''), truncated: true } : { content: value };
}

function priorResult(child: TaskRecord): NonNullable<TaskRecord['priorDelegations']>[number] {
  const result = { botName: child.botSnapshot.name, status: child.status };
  if (!child.response) return result;
  const { content, truncated } = cutCharacters(child.response, PRIOR_RESULT_MAX);
  return { ...result, response: withTruncationNote(child, content), ...(truncated ? { truncated } : {}) };
}

/** A result that stopped at the model's output cap says so in its own text, wherever another assistant reads it. */
export function withTruncationNote(task: TaskRecord, response: string): string {
  return task.responseTruncated ? `${response}\n${TRUNCATED_RESULT_NOTE}` : response;
}

const MATERIAL_TRUNCATED_NOTE = '（材料过长，只给了开头）';

/** What the specialist's own chat shows it was handed: the objective, then the material once. */
function handedMessage(objective: string, material: TaskRecord['sharedMaterial']): string {
  if (!material) return objective;
  return `${objective}\n\n${material.content}${material.truncated ? MATERIAL_TRUNCATED_NOTE : ''}`;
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
    const origin = parent.origin ?? 'chat';
    if (!['chat', 'group'].includes(origin) || parent.parentTaskId || parent.routineExecution || parent.replyRetryOf) {
      throw new AppError('只有用户当前聊天任务可以交接', 403);
    }
    if (origin === 'group') {
      const group = parent.groupId ? this.store.get<GroupChat>(GROUP_KIND, parent.groupId) : undefined;
      if (!group || group.status !== 'active') throw new AppError('群聊已归档，不能再交给成员', 409);
      if (group.hostBotId !== parent.botId) throw new AppError('只有群的主持可以交给成员', 403);
    }
    const source = this.bots.get(parent.botId);
    if (!parent.botSnapshot.isMain || parent.botSnapshot.botId !== parent.botId || !source.isMain || source.status !== 'active'
      || source.ownerId !== parent.botSnapshot.ownerId) throw new AppError('只有主助手可以交接任务', 403);
    return parent;
  }

  /**
   * A group message names its members by @, as ids frozen when it was sent; each one is asked the user's own words,
   * which the host cannot rewrite.
   */
  private groupSelection(parent: TaskRecord): DelegationSelection {
    const mentions = parent.groupMentions ?? [];
    if (!mentions.length) throw new AppError('这条群消息没有 @ 成员，交给成员要等你确认', 403);
    return {
      targets: mentions.map(id => {
        const member = parent.groupMembers?.find(candidate => candidate.botId === id);
        if (!member) throw new AppError('只能交给本群的成员', 403);
        const { botId, name, purpose, profileVersion } = member;
        return { candidate: { botId, name, purpose, profileVersion }, objective: parent.prompt };
      }),
    };
  }

  admit(parentTaskId: string, args: { botId: string; objective: string }): TaskRecord {
    const botId = text(args.botId, 'Bot 标识', 160);
    const objective = text(args.objective, '交接任务', HANDOFF_OBJECTIVE_MAX);
    // Cancellation must block even a saved replay. Target configuration checks belong only to first admission.
    const group = this.parent(parentTaskId).origin === 'group';
    // In a group the objective is the user's message, so a replay with other wording is still the same handoff.
    const fingerprint = JSON.stringify(group ? { botId } : { botId, objective });
    // One key per named assistant: a replay after a crash finds each saved child instead of handing off again.
    const admitted = this.store.once(`handoff:${parentTaskId}:${botId}`, fingerprint, () => {
      const parent = this.parent(parentTaskId);
      const selected = group ? this.groupSelection(parent) : namedDelegation(parent);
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
      // The memo comes from the parent's message at admission, never from the model's tool arguments.
      const material = selected.material ? cutCharacters(selected.material, HANDOFF_MATERIAL_MAX) : undefined;
      const child: TaskRecord = {
        taskId, runId: taskId, botId, revision: 1, prompt: selection.objective, botSnapshot: structuredClone(target),
        status: 'queued', phase: '等待专业 Bot 执行', origin: 'delegation', parentTaskId,
        history: [], routineContext: [], delegationContext: [],
        libraryContext: structuredClone(parent.libraryContext ?? []),
        librarySnapshot: structuredClone(parent.librarySnapshot ?? []),
        // The specialist works with the shared memories and its own, never with the main assistant's.
        memoryContext: frozenMemories(
          this.store.list<SharedMemory>(SHARED_MEMORY_KIND), this.store.listWhere<BotMemory>('bot-memory', { botId }),
        ),
        capabilities,
        ...(skills.length ? { skillSnapshot: skills } : {}),
        ...(earlier.length ? { priorDelegations: earlier.map(priorResult) } : {}),
        ...(material ? { sharedMaterial: material } : {}),
        ...(parent.pageReference ? {
          pageReference: {
            ...structuredClone(parent.pageReference),
            action: parent.pageReference.botId === botId ? parent.pageReference.action : 'read',
          },
        } : {}),
        // A member reads the same frozen group record as the host; never the host's or its own chat with the user.
        ...(parent.groupId ? { groupId: parent.groupId, groupTranscript: structuredClone(parent.groupTranscript ?? []) } : {}),
        ...this.rework(parent, botId),
        maxRequests: parent.maxRequests, delayMs: parent.delayMs, createdAt: now, updatedAt: now,
      };
      const route = isLiveTask(parent) ? this.routeModel?.(child) : undefined;
      if (route) child.modelRoute = route;
      else if (parent.model) child.model = structuredClone(parent.model);
      else if (!isLiveTask(parent)) {
        child.model = { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' };
      } else {
        throw modelAdmissionError({ mode: 'unavailable', canRun: false });
      }
      this.store.put('task', taskId, child);
      // What happens in a group stays in the group: the member's own chat gets no copy of the request.
      if (!group) this.store.message(botId, 'user', handedMessage(selection.objective, material), taskId);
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

  /** 继续修改 in a group: the member who made the result reads its last version (frozen at admission); its reply is the next. */
  private rework(parent: TaskRecord, botId: string): Pick<TaskRecord, 'revisionOf' | 'sourceContext'> {
    const reworks = parent.groupReworks;
    if (!reworks || reworks.botId !== botId) return {};
    return { revisionOf: reworks.deliverableId, sourceContext: { ...reworks.source, materials: 'snapshot' } };
  }

  children(parentTaskId: string): TaskRecord[] {
    this.tasks.get(parentTaskId);
    return this.tasks.children(parentTaskId).filter(task => task.origin === 'delegation');
  }
}
