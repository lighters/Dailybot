import { pageFacts } from '../contracts/page-facts.js';
import { instructionBound, INSTRUCTION_LIMITS } from '../bots/action-guard.js';
import { namedDelegation } from '../bots/delegation-intent.js';
import { AppError, isLiveTask, taskDelegations, text, type BotDefinition, type TaskRecord } from '../contracts/domain.js';
import { deliverableId, type Deliverable } from '../contracts/deliverable.js';
import { withDigest } from '../contracts/digest.js';
import { GROUP_KIND, type GroupChat } from '../contracts/group-chat.js';
import {
  PAGE_BODY_MAX, PAGE_TITLE_MAX, pageIntent, type PageDetail, type PageReference, type PageReferenceInput,
} from '../contracts/pages.js';
import type { ProductStore } from '../storage/product-store.js';

const MISSING = '文档不存在或已不可用';
const DENIED = '本轮消息没有授权发布文档';
interface PublishPageInput { instruction: string; title: string; content: string }

export class PageService {
  constructor(private store: ProductStore) {}

  private author(botId: string): BotDefinition {
    const bot = this.store.get<BotDefinition>('bot', botId);
    if (!bot || bot.status !== 'active') throw new AppError('文档作者已不可用', 409);
    return bot;
  }

  private scope(botId: string, groupId?: string): GroupChat | undefined {
    this.author(botId);
    if (!groupId) return undefined;
    const group = this.store.get<GroupChat>(GROUP_KIND, groupId);
    if (!group || group.status !== 'active' ||
      (group.hostBotId !== botId && !group.memberBotIds.includes(botId))) {
      throw new AppError('文档所在群已不可用或作者已离群', 409);
    }
    this.author(group.hostBotId);
    return group;
  }

  private versions(deliverable: Deliverable): Deliverable[] {
    return this.store.listWhere<Deliverable>('deliverable', { botId: deliverable.botId })
      .filter(item => item.rootId === deliverable.rootId && item.groupId === deliverable.groupId)
      .sort((a, b) => a.version - b.version || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  readBody(id: string): Omit<PageDetail, 'versions'> {
    const deliverable = this.store.get<Deliverable>('deliverable', id);
    if (!deliverable || (!deliverable.page && deliverable.excluded !== false)) {
      throw new AppError(MISSING, 404);
    }
    const task = this.store.get<TaskRecord>('task', deliverable.taskId);
    if (!task || task.messageRecalledAt || task.botId !== deliverable.botId || task.groupId !== deliverable.groupId) {
      throw new AppError(MISSING, 404);
    }
    this.scope(deliverable.botId, deliverable.groupId);
    if (task.parentTaskId) {
      const parent = this.store.get<TaskRecord>('task', task.parentTaskId);
      if (!parent || parent.messageRecalledAt) throw new AppError(MISSING, 404);
      this.scope(parent.botId, parent.groupId);
    }
    if (!deliverable.page && (task.status !== 'succeeded' || !task.response?.trim())) throw new AppError(MISSING, 404);
    return {
      deliverable,
      ...(!task.parentTaskId && !task.groupId && task.appSource
        ? { appSource: task.appSource, appSourceReceipt: task.appSourceReceipt } : {}),
      content: deliverable.page?.content ?? withDigest(task.response ?? '', task.digest),
      ...pageFacts(deliverable, task),
    };
  }

  read(id: string): PageDetail {
    const detail = this.readBody(id);
    return {
      ...detail,
      versions: this.versions(detail.deliverable).filter(item => {
        const source = this.store.get<TaskRecord>('task', item.taskId);
        return source && !source.messageRecalledAt;
      }),
    };
  }

  freeze(
    botId: string, input: PageReferenceInput, prompt: string, groupId?: string, mentions: readonly string[] = [],
  ): PageReference {
    const { deliverable, content } = this.read(input.id);
    const group = this.scope(botId, groupId);
    const source = this.store.get<TaskRecord>('task', deliverable.taskId);
    const parent = source?.parentTaskId ? this.store.get<TaskRecord>('task', source.parentTaskId) : undefined;
    const conversationBotId = !groupId && parent ? parent.botId : deliverable.botId;
    if (deliverable.groupId !== groupId || (!groupId && conversationBotId !== botId)) throw new AppError(MISSING, 404);
    if (!Number.isInteger(input.version) || input.version !== deliverable.version) {
      throw new AppError('文档版本已变化，请重新打开后再发送', 409);
    }
    const delegated = !groupId && parent ? namedDelegation({
      prompt, delegationContext: this.store.listWhere<BotDefinition>('bot', { status: ['active'] })
        .filter(bot => !bot.isMain).map(bot => ({ botId: bot.botId, name: bot.name, purpose: bot.purpose,
          profileVersion: bot.profileVersion })),
    }) : undefined;
    const target = delegated && !('question' in delegated)
      ? delegated.targets.find(item => item.candidate.botId === deliverable.botId) : undefined;
    const revisionPrompt = !groupId && parent ? target?.objective : prompt;
    const action = revisionPrompt && pageIntent(revisionPrompt) === 'revise' ? 'revise' : 'read';
    if (action === 'revise' && group && deliverable.botId !== group.hostBotId && !mentions.includes(deliverable.botId)) {
      throw new AppError('修改群文档请 @ 原作者', 409);
    }
    return {
      id: deliverable.id, version: deliverable.version, rootId: deliverable.rootId, title: deliverable.title,
      content, botId: deliverable.botId, taskId: deliverable.taskId, action,
      ...(groupId ? { groupId } : {}),
    };
  }

  private active(task: TaskRecord): void {
    if (!['queued', 'running'].includes(task.status) || task.cancellationPending || task.messageRecalledAt) {
      throw new AppError('任务已停止，不能再发布文档', 409);
    }
    this.scope(task.botId, task.groupId);
    if (task.questionId || task.routineExecution || task.routineResult || task.replyRetryOf
      || task.simulationRetryOf || task.mailSnapshot ||
      !['chat', 'group', 'delegation'].includes(task.origin ?? 'chat')) throw new AppError(DENIED, 403);
  }

  /** A delegated objective written by a model never supplies the user's permission to publish. */
  private userRequest(task: TaskRecord): string {
    if (task.origin !== 'delegation') return task.prompt;
    const parent = task.parentTaskId ? this.store.get<TaskRecord>('task', task.parentTaskId) : undefined;
    if (!parent || parent.parentTaskId || !taskDelegations(parent).some(item => item.childTaskId === task.taskId &&
      item.botId === task.botId) || parent.groupId !== task.groupId) throw new AppError(DENIED, 403);
    this.active(parent);
    if (parent.pageReference?.action === 'read' ||
      (parent.pageReference && parent.pageReference.id !== task.pageReference?.id)) throw new AppError(DENIED, 403);
    if (parent.origin === 'group') {
      if (!parent.groupMentions?.includes(task.botId)) throw new AppError(DENIED, 403);
      return parent.prompt;
    }
    const selection = namedDelegation(parent);
    const target = selection && !('question' in selection)
      ? selection.targets.find(item => item.candidate.botId === task.botId) : undefined;
    if (!target) throw new AppError(DENIED, 403);
    return target.objective;
  }

  private matchesRequest(task: TaskRecord, request: string) {
    if (task.pageReference?.action === 'read') return false;
    return pageIntent(request) === (task.pageReference ? 'revise' : 'create');
  }

  private editionToRevise(task: TaskRecord) {
    const reference = task.pageReference;
    if (!reference) return;
    const previous = this.read(reference.id).deliverable;
    if (previous.botId !== task.botId || previous.groupId !== task.groupId || reference.botId !== task.botId ||
      reference.groupId !== task.groupId || reference.rootId !== previous.rootId || reference.version !== previous.version ||
      this.versions(previous).at(-1)?.id !== previous.id) {
      throw new AppError('文档版本冲突，请打开最新版本后再修改', 409);
    }
    return previous;
  }

  /** Filter the tool before the first model call. The write still rechecks the task and the exact quoted instruction. */
  canOfferPublication(task: TaskRecord): boolean {
    try {
      if (!this.matchesRequest(task, this.userRequest(task))) return false;
      this.active(task);
      this.editionToRevise(task);
      return !this.store.get<Deliverable>('deliverable', deliverableId(task.taskId));
    } catch (error) {
      if (error instanceof AppError) return false;
      throw error;
    }
  }

  publish(taskId: string, input: PublishPageInput): Deliverable {
    const instruction = text(input.instruction, '发布指令', INSTRUCTION_LIMITS.maxLength);
    const title = text(input.title, '文档标题', PAGE_TITLE_MAX);
    text(input.content, '文档正文', PAGE_BODY_MAX);
    const content = input.content;
    return this.store.once(`page:${taskId}`, JSON.stringify(input), () => {
      const task = this.store.get<TaskRecord>('task', taskId);
      if (!task) throw new AppError('任务不存在', 404);
      this.active(task);
      if (!instructionBound(task.prompt, instruction)) throw new AppError('发布指令必须摘自当前用户消息', 403);
      const request = this.userRequest(task);
      if (!this.matchesRequest(task, request) || !instructionBound(request, instruction)) {
        throw new AppError(DENIED, 403);
      }
      const existing = this.store.get<Deliverable>('deliverable', deliverableId(taskId));
      if (existing) throw new AppError('这个任务已有成果，不能再次发布', 409);
      const previous = this.editionToRevise(task);
      const id = deliverableId(taskId);
      const deliverable: Deliverable = {
        id, taskId, botId: task.botId, title, createdAt: new Date().toISOString(),
        rootId: previous?.rootId ?? id, version: previous ? previous.version + 1 : 1,
        ...(previous ? { previousId: previous.id } : {}),
        ...(task.groupId ? { groupId: task.groupId } : {}),
        page: { content, simulated: !isLiveTask(task) },
      };
      this.store.put('deliverable', id, deliverable);
      this.store.appendEvent({ type: 'task.updated', taskId, botId: task.botId, data: { deliverableId: id } });
      return deliverable;
    });
  }
}
