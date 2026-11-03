import { randomUUID } from 'node:crypto';
import { AppError, text, type BotDefinition, type ChatMessage, type TaskRecord } from '../contracts/domain.js';
import {
  CONFIRMED_CARD_SPEAKER, GROUP_BUSY, GROUP_KIND, GROUP_MEMBER_MAX, GROUP_NAME_MAX, GROUP_TRANSCRIPT_MESSAGE_MAX, GROUP_TRANSCRIPT_MESSAGES,
  GROUP_TRANSCRIPT_TOTAL_MAX, GROUP_MENTION_OUTSIDE, groupConversationId,
  type GroupChat, type GroupListing, type GroupMemberSnapshot, type GroupTranscriptEntry,
} from '../contracts/group-chat.js';
import type { ProductStore } from '../storage/product-store.js';
import type { Deliverable } from '../contracts/deliverable.js';
import type { PageReferenceInput } from '../contracts/pages.js';
import type { BotService } from '../bots/service.js';
import type { SendOptions, TaskService } from './service.js';

const BUSY_CHANGE = '群里还有消息在进行，先停止再改成员或归档';
const ARCHIVED = '群聊已归档';
/** Recalled messages and system lines are skipped, so the page read is wider than what is kept. */
const TRANSCRIPT_SCAN = GROUP_TRANSCRIPT_MESSAGES * 3;
const USER_SPEAKER = '你';

export interface GroupCreateInput { name?: unknown; memberBotIds: unknown; requestId: unknown }
export interface GroupUpdateInput { name?: unknown; memberBotIds?: unknown; expectedRevision: unknown }
export interface GroupSendInput {
  content: unknown;
  mentions?: unknown;
  clientRequestId: unknown;
  quoteMessageId?: string;
  pageReference?: PageReferenceInput;
  /** Files given in this group for this message (see LibraryService.attach). */
  attachmentIds?: string[];
  /** The message whose material this one reads (a confirmed hand-off card posts for the message that made it). */
  materialsOf?: TaskRecord;
  /** 继续修改: a result said in this group; its author must be @-mentioned. */
  revisionOf?: string;
  /** The hand-off card whose confirmation posts this message. */
  cardId?: string;
  /** A question card's answer: the asking message again, with its material and the answers as data. */
  answer?: Pick<SendOptions, 'answers' | 'rerunOf' | 'revisionOf' | 'guard' | 'onAdmitted'>;
}

function idList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id || id.length > 160)) {
    throw new AppError(`${field}无效`);
  }
  return value as string[];
}

function cut(content: string, max: number): { content: string; truncated?: true } {
  const characters = Array.from(content);
  return characters.length > max ? { content: characters.slice(0, max).join(''), truncated: true } : { content };
}

export class GroupChatService {
  constructor(private store: ProductStore, private bots: BotService, private tasks: TaskService) {}

  list(): GroupChat[] {
    return this.store.list<GroupChat>(GROUP_KIND);
  }

  listing(group: GroupChat): GroupListing {
    return {
      group,
      host: this.bots.get(group.hostBotId),
      members: group.memberBotIds.map(id => this.bots.get(id)),
      busy: this.inProgress(group.groupId) !== undefined,
    };
  }

  get(groupId: string): GroupChat {
    const group = this.store.get<GroupChat>(GROUP_KIND, groupId);
    if (!group) throw new AppError('群聊不存在', 404);
    return group;
  }

  private host(): BotDefinition {
    const host = this.bots.list().find(bot => bot.isMain && bot.status === 'active');
    if (!host) throw new AppError('没有可主持群聊的主助手', 409);
    return host;
  }

  /**
   * Specialists only: the host's owner's, never the host, 1 to GROUP_MEMBER_MAX of them. A member archived since it
   * joined may stay, so other members can still be changed; only a new one has to be active.
   */
  private members(host: BotDefinition, value: unknown, current: readonly string[] = []): BotDefinition[] {
    const ids = idList(value, '群成员');
    if (new Set(ids).size !== ids.length) throw new AppError('同一个助手只能加入一次');
    if (ids.length < 1 || ids.length > GROUP_MEMBER_MAX) throw new AppError(`群里要有 1–${GROUP_MEMBER_MAX} 位专业助手`);
    return ids.map(id => {
      if (id === host.botId) throw new AppError('主助手会自动主持群聊，不用再添加');
      const bot = this.bots.get(id);
      if (bot.ownerId !== host.ownerId) throw new AppError('助手不属于当前用户', 403);
      if (bot.status !== 'active' && !current.includes(id)) throw new AppError(`${bot.name}已归档，不能加入群聊`, 409);
      return bot;
    });
  }

  private name(value: unknown, members: readonly BotDefinition[]): string {
    if (value !== undefined && value !== '') return text(value, '群名', GROUP_NAME_MAX);
    return Array.from(members.map(bot => bot.name).join('、')).slice(0, GROUP_NAME_MAX).join('');
  }

  create(input: GroupCreateInput): GroupChat {
    const requestId = text(input.requestId, '请求标识', 160);
    const fingerprint = JSON.stringify({ name: input.name ?? '', memberBotIds: input.memberBotIds });
    const created = this.store.once(`group-create:${requestId}`, fingerprint, () => {
      const host = this.host();
      const members = this.members(host, input.memberBotIds);
      const now = new Date().toISOString();
      const group: GroupChat = {
        groupId: randomUUID(), ownerId: host.ownerId, name: this.name(input.name, members), hostBotId: host.botId,
        memberBotIds: members.map(bot => bot.botId), status: 'active', revision: 1, createdAt: now, updatedAt: now,
      };
      this.store.put(GROUP_KIND, group.groupId, group);
      const names = [`${host.name}（主持）`, ...members.map(bot => bot.name)].join('、');
      this.store.message(groupConversationId(group.groupId), 'system', `你创建了群聊「${group.name}」· 成员：${names}`);
      return group;
    });
    return this.get(created.groupId);
  }

  /** Rename and member changes bump the revision; a message already sent keeps the members it froze. */
  update(groupId: string, input: GroupUpdateInput): GroupChat {
    return this.store.transaction(() => {
      const group = this.active(groupId);
      if (input.expectedRevision !== group.revision) throw new AppError('群聊已被修改，请刷新后再试', 409);
      const host = this.bots.get(group.hostBotId);
      const members = input.memberBotIds === undefined ? undefined : this.members(host, input.memberBotIds, group.memberBotIds);
      const changedMembers = members && members.map(bot => bot.botId).join() !== group.memberBotIds.join();
      if (changedMembers && this.inProgress(groupId)) throw new AppError(BUSY_CHANGE, 409);
      const name = input.name === undefined ? group.name : text(input.name, '群名', GROUP_NAME_MAX);
      const next: GroupChat = {
        ...group, name, memberBotIds: members ? members.map(bot => bot.botId) : group.memberBotIds,
        revision: group.revision + 1, updatedAt: new Date().toISOString(),
      };
      this.store.put(GROUP_KIND, groupId, next);
      const conversation = groupConversationId(groupId);
      if (name !== group.name) this.store.message(conversation, 'system', `群名改为「${name}」`);
      if (changedMembers && members) this.store.message(conversation, 'system', `成员：${members.map(bot => bot.name).join('、')}`);
      return next;
    });
  }

  /** Archiving keeps every message; there is no deleting a group. */
  archive(groupId: string): GroupChat {
    return this.store.transaction(() => {
      const group = this.active(groupId);
      if (this.inProgress(groupId)) throw new AppError(BUSY_CHANGE, 409);
      const next: GroupChat = { ...group, status: 'archived', revision: group.revision + 1, updatedAt: new Date().toISOString() };
      this.store.put(GROUP_KIND, groupId, next);
      return next;
    });
  }

  active(groupId: string): GroupChat {
    const group = this.get(groupId);
    if (group.status !== 'active') throw new AppError(ARCHIVED, 409);
    return group;
  }

  /** The group's message still being answered, if any: one at a time keeps every frozen record complete. */
  inProgress(groupId: string): TaskRecord | undefined {
    return this.store.listWhere<TaskRecord>('task', { groupId, status: ['queued', 'running'], topLevel: true })[0];
  }

  /** The group's own messages as tasks, oldest first; with a limit, only the newest that many. */
  runs(groupId: string, limit?: number): TaskRecord[] {
    this.get(groupId);
    return this.store.listWhere<TaskRecord>('task', {
      groupId, topLevel: true, ...(limit ? { order: 'desc' as const, limit } : {}),
    });
  }

  messages(groupId: string, limit: number): ChatMessage[] {
    this.get(groupId);
    return this.store.chatPage(groupConversationId(groupId), limit);
  }

  send(groupId: string, input: GroupSendInput): TaskRecord {
    const requestId = text(input.clientRequestId, '请求标识', 160);
    // Ordered and without repeats: the first mention of an assistant decides when it replies.
    const mentioned = [...new Set(input.mentions === undefined ? [] : idList(input.mentions, '@ 的成员'))];
    const group = this.get(groupId);
    // @ of the host alone is the same as no @: the host answers either way.
    const mentions = mentioned.filter(id => id !== group.hostBotId);
    if (mentions.length > GROUP_MEMBER_MAX) throw new AppError(`一条消息最多 @ ${GROUP_MEMBER_MAX} 位助手`);
    return this.tasks.send(group.hostBotId, typeof input.content === 'string' ? input.content : '', requestId, {
      ...(input.quoteMessageId ? { quoteMessageId: input.quoteMessageId } : {}),
      ...(input.pageReference ? { pageReference: input.pageReference } : {}),
      ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
      ...(input.materialsOf ? { materialsOf: input.materialsOf } : {}),
      ...input.answer,
      group: {
        groupId,
        mentions,
        ...(input.cardId ? { cardId: input.cardId } : {}),
        ...(input.revisionOf !== undefined ? { reworks: text(input.revisionOf, '成果引用', 160) } : {}),
        admit: () => {
          const current = this.active(groupId);
          if (this.inProgress(groupId)) throw new AppError(GROUP_BUSY, 409);
          const outside = mentions.find(id => !current.memberBotIds.includes(id));
          if (outside) throw new AppError(GROUP_MENTION_OUTSIDE, 403);
          // Refused before any request is spent, with the reason, rather than a hand-off that cannot start.
          const archived = mentions.map(id => this.bots.get(id)).find(bot => bot.status !== 'active');
          if (archived) throw new AppError(`${archived.name}已归档，不能 @ 它；恢复它或从群里移出`, 409);
          const members = current.memberBotIds.map(id => this.bots.get(id)).filter(bot => bot.status === 'active')
            .map((bot): GroupMemberSnapshot => ({
              botId: bot.botId, name: bot.name, purpose: bot.purpose, profileVersion: bot.profileVersion,
            }));
          // Checked here, inside the admission, so a replay of an admitted message never re-checks a later state.
          const reworks = input.revisionOf === undefined ? undefined : this.reworked(current, input.revisionOf, mentions);
          return { revision: current.revision, members, transcript: this.transcript(groupId), ...(reworks ? { reworks } : {}) };
        },
      },
    });
  }

  /** Whether a group send got in, by its request id; asked about a send whose answer was lost, instead of resending it. */
  admittedRequest(groupId: string, requestId: string): TaskRecord {
    this.get(groupId);
    const admitted = this.store.onceResult<TaskRecord>(`group-send:${groupId}:${text(requestId, '请求标识', 160)}`);
    if (!admitted) throw new AppError('这条消息没有送达', 404);
    return this.tasks.get(admitted.taskId);
  }

  /** 继续修改 in a group: only a saved result said in this group, and only by @-naming the member who made it. */
  private reworked(group: GroupChat, deliverableId: string, mentions: readonly string[]): NonNullable<TaskRecord['groupReworks']> {
    const result = this.store.get<Deliverable>('deliverable', deliverableId);
    if (!result || result.groupId !== group.groupId) throw new AppError('成果不存在或不是在这个群里说的', 404);
    const source = this.store.get<TaskRecord>('task', result.taskId);
    if (!source || source.messageRecalledAt) throw new AppError('这条成果的消息已撤回，不能继续修改', 409);
    if (result.excluded !== false) throw new AppError('先把这条回复保存为成果，再继续修改', 409);
    if (result.botId === group.hostBotId) throw new AppError('主持的回答不能这样继续修改，直接在群里说要怎么改即可', 409);
    if (!mentions.includes(result.botId)) {
      throw new AppError(`继续修改要 @ 这份成果的作者：${source.botSnapshot.name}`, 409);
    }
    return {
      deliverableId: result.id, botId: result.botId,
      source: { taskId: source.taskId, prompt: source.prompt, response: source.response ?? '', createdAt: source.createdAt },
    };
  }

  /** The newest messages before this one, as every member of the message reads them. */
  private transcript(groupId: string): GroupTranscriptEntry[] {
    const page = this.store.chatPage(groupConversationId(groupId), TRANSCRIPT_SCAN);
    // A recalled message takes its replies with it: the host's and every member's task carries the recall time.
    const said = page
      .map(message => ({ message, task: message.taskId ? this.store.get<TaskRecord>('task', message.taskId) : undefined }))
      .filter(({ message, task }) => message.role !== 'system' && !message.recalledAt && !task?.messageRecalledAt)
      .slice(-GROUP_TRANSCRIPT_MESSAGES);
    const entries: GroupTranscriptEntry[] = [];
    let room = GROUP_TRANSCRIPT_TOTAL_MAX;
    for (const { message, task } of [...said].reverse()) {
      if (room <= 0) break;
      const one = cut(message.content, Math.min(GROUP_TRANSCRIPT_MESSAGE_MAX, room));
      room -= Array.from(one.content).length;
      const speaker = message.role === 'assistant' ? task?.botSnapshot.name ?? '助手'
        : task?.groupCardId ? CONFIRMED_CARD_SPEAKER : USER_SPEAKER;
      entries.unshift({ speaker, role: message.role === 'user' ? 'user' : 'assistant', createdAt: message.createdAt, ...one });
    }
    return entries;
  }
}
