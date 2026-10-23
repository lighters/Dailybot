import { MAX_DELEGATIONS } from '../bots/delegation-intent.js';
import type { BotDefinition } from './domain.js';

export const GROUP_KIND = 'group-chat';
export const GROUP_REVISION_KIND = 'group-chat-rev';
/** Specialists in one group, besides the main assistant who hosts it; the same cap as one message's handoffs. */
export const GROUP_MEMBER_MAX = MAX_DELEGATIONS;
export const GROUP_NAME_MAX = 40;
/** The longest message a group takes, as a chat message does. */
export const GROUP_MESSAGE_MAX = 8000;
/** What every member of one message reads of the group: the newest messages before it, each and in all cut. */
export const GROUP_TRANSCRIPT_MESSAGES = 20;
export const GROUP_TRANSCRIPT_MESSAGE_MAX = 2000;
export const GROUP_TRANSCRIPT_TOTAL_MAX = 8000;
/**
 * Only this exact reply may omit a closing line, after persisted tasks confirm one named member returned a result.
 * A leading marker never hides subsequent text or an incomplete handoff; the task keeps the reply for work records.
 */
export const NO_CLOSING_MARK = '【无需收尾】';
/** The line Dailybot writes for a host that said nothing after its members: a status, never a result. */
export const GROUP_STATUS_PREFIX = '群聊执行结果：';
/** How the group record names a message the user posted by confirming a card, so it never reads as their words. */
export const CONFIRMED_CARD_SPEAKER = '你确认的交办';
export const GROUP_MENTION_OUTSIDE = '只能 @ 本群的成员';
/** One message of a group at a time; a hand-off card confirmed meanwhile waits rather than failing. */
export const GROUP_BUSY = '群里还有助手在回复，停止或等它完成后再发';

export interface GroupChat {
  groupId: string;
  ownerId: string;
  name: string;
  /** The main assistant when the group was made; it hosts every message and never changes. */
  hostBotId: string;
  /** Specialists in the order they joined, without the host. */
  memberBotIds: string[];
  status: 'active' | 'archived';
  /** Bumped by every change of name or members; each revision is kept as a group-chat-rev record. */
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** Who was in the group at one revision, for work records written under it. */
export interface GroupChatRevision {
  groupId: string;
  revision: number;
  name: string;
  memberBotIds: string[];
  createdAt: string;
}

/** One message of the group as a member read it; frozen into the message's tasks. */
export interface GroupTranscriptEntry {
  speaker: string;
  role: 'user' | 'assistant';
  createdAt: string;
  content: string;
  truncated?: true;
}

/** A member as the message saw it: a later rename or new profile does not change who was asked. */
export interface GroupMemberSnapshot {
  botId: string;
  name: string;
  purpose: string;
  profileVersion: number;
}

/** The messages table keys a group's conversation by this id; it never collides with a Bot id. */
export function groupConversationId(groupId: string): string {
  return `group:${groupId}`;
}

/** Where a task's messages go: its group's conversation, else its own assistant's chat. */
export function conversationOf(task: { botId: string; groupId?: string }): string {
  return task.groupId ? groupConversationId(task.groupId) : task.botId;
}

/** A group as the rail, the header and 群聊详情 show it: who hosts it, who is in it, and whether a message is going. */
export interface GroupListing {
  group: GroupChat;
  host: BotDefinition;
  members: BotDefinition[];
  /** A message of the group is still being answered. */
  busy?: boolean;
}
