import type { BotDefinition, ChatMessage } from '../../src/contracts/domain';
import { GROUP_MENTION_OUTSIDE } from '../../src/contracts/group-chat';
import type { PageReferenceInput } from '../../src/contracts/pages';
import { pendingFresh, record } from './pending-send';

type Member = { botId: string; name: string };
type Mention = Member & { start: number; end: number };
/** 继续修改 of a result said in the group: which one, and the member who made it (who must stay @-named). */
type Rework = { id: string; title: string; version: number; botId: string };
export type GroupDraft = {
  content: string; mentions: Mention[]; needsMentionSelection?: boolean; quote?: Pick<ChatMessage, 'id' | 'role' | 'content' | 'taskId'>;
  revision?: Rework;
};
type GroupMessage = {
  content: string; mentions: string[]; quoteMessageId?: string; attachmentIds?: string[]; revisionOf?: string;
  pageReference?: PageReferenceInput;
};
function pageReference(value: unknown): value is PageReferenceInput {
  return record(value) && typeof value.id === 'string' && value.id.length > 0
    && typeof value.version === 'number' && Number.isSafeInteger(value.version) && value.version > 0;
}
const REWORK_NEEDS_AUTHOR = '继续修改要 @ 这份成果的作者；可以取消继续修改，或从 @ 列表重新选择作者。';
type GroupRequest = GroupMessage & { requestId: string };
const INVALID_MENTION = '点名信息已失效，请从 @ 列表重新选择成员后发送。';
const TYPING_MENTION = /@([^\s@]*)$/u;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(id => typeof id === 'string');
const word = (value: string) => /[\p{L}\p{N}_]/u.test(value);
function mention(value: unknown): value is Mention {
  return record(value) && typeof value.botId === 'string' && typeof value.name === 'string'
    && typeof value.start === 'number' && Number.isInteger(value.start) && value.start >= 0
    && typeof value.end === 'number' && Number.isInteger(value.end) && value.end > value.start;
}
function rework(value: unknown): value is Rework {
  return record(value) && typeof value.id === 'string' && typeof value.title === 'string' && typeof value.version === 'number'
    && typeof value.botId === 'string';
}
function intact(content: string, entry: Mention): boolean {
  return content.slice(entry.start, entry.end) === `@${entry.name}` && !word(content[entry.end] ?? '');
}

/** Old text-only drafts keep their words, but never acquire a guessed recipient identity. */
export function restoreGroupDraft(raw: string | null): GroupDraft {
  const empty = { content: raw ?? '', mentions: [] };
  if (!raw?.startsWith('{')) return empty;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return empty; }
  if (!record(value) || typeof value.content !== 'string' || !Array.isArray(value.mentions)) return empty;
  const quote: GroupDraft['quote'] = record(value.quote) && typeof value.quote.id === 'string' && typeof value.quote.content === 'string'
    && (value.quote.role === 'user' || value.quote.role === 'assistant')
    ? { id: value.quote.id, content: value.quote.content, role: value.quote.role,
      ...(typeof value.quote.taskId === 'string' ? { taskId: value.quote.taskId } : {}) } : undefined;
  return {
    content: value.content, mentions: value.mentions.filter(mention),
    ...(value.needsMentionSelection === true ? { needsMentionSelection: true } : {}), ...(quote ? { quote } : {}),
    ...(rework(value.revision) ? { revision: value.revision } : {}),
  };
}

/** The post-edit caret disambiguates deleting identical prefixes; intersected mention tokens lose their identity. */
export function editGroupDraft(draft: GroupDraft, content: string, caret = content.length): GroupDraft {
  let end = caret;
  let oldEnd = caret + draft.content.length - content.length;
  if (oldEnd < 0 || draft.content.slice(oldEnd) !== content.slice(end)) {
    let suffix = 0;
    while (suffix < Math.min(draft.content.length, content.length)
      && draft.content[draft.content.length - suffix - 1] === content[content.length - suffix - 1]) suffix++;
    end = content.length - suffix;
    oldEnd = draft.content.length - suffix;
  }
  let start = 0;
  while (start < Math.min(end, oldEnd) && draft.content[start] === content[start]) start++;
  const delta = end - oldEnd;
  const mentions = draft.mentions.flatMap(entry => {
    if (entry.end <= start) return [entry];
    if (entry.start >= oldEnd) return [{ ...entry, start: entry.start + delta, end: entry.end + delta }];
    return [];
  }).filter(entry => intact(content, entry));
  const unbound = [...content.matchAll(/(^|[^\p{L}\p{N}_])@/gu)]
    .some(match => !mentions.some(entry => entry.start === match.index + match[1].length));
  const damaged = draft.mentions.some(entry => !mentions.some(next => next.botId === entry.botId));
  return { ...draft, content, mentions, needsMentionSelection: unbound && (draft.needsMentionSelection || damaged) };
}

export function pickGroupMember(draft: GroupDraft, bot: Member, caret: number): { draft: GroupDraft; caret: number } {
  const match = TYPING_MENTION.exec(draft.content.slice(0, caret));
  if (!match) return { draft, caret };
  const start = caret - match[0].length;
  const label = `@${bot.name}`;
  const before = `${draft.content.slice(0, start)}${label} `;
  const next = editGroupDraft(draft, before + draft.content.slice(caret), before.length);
  return {
    draft: {
      ...next, mentions: [...next.mentions, { botId: bot.botId, name: bot.name, start, end: start + label.length }],
      needsMentionSelection: false,
    },
    caret: before.length,
  };
}

export function groupMessage(
  draft: GroupDraft, members: readonly Member[], reference?: PageReferenceInput,
): GroupMessage {
  if (draft.needsMentionSelection) throw new Error(INVALID_MENTION);
  const picked = [...draft.mentions].sort((a, b) => a.start - b.start);
  let previousEnd = 0;
  for (const entry of picked) {
    if (entry.start < previousEnd) throw new Error(INVALID_MENTION);
    previousEnd = entry.end;
    if (!intact(draft.content, entry) || !members.some(bot => bot.botId === entry.botId && bot.name === entry.name)) {
      throw new Error(INVALID_MENTION);
    }
  }
  // A visible member mention without a selected token (old draft, paste, edited name) must not silently ask the host.
  for (const member of members) {
    let at = draft.content.indexOf(`@${member.name}`);
    while (at >= 0) {
      const before = draft.content[at - 1] ?? '';
      const end = at + member.name.length + 1;
      if (!word(before) && !word(draft.content[end] ?? '')
        && !picked.some(entry => entry.start === at && entry.end >= end)) throw new Error(INVALID_MENTION);
      at = draft.content.indexOf(`@${member.name}`, at + 1);
    }
  }
  const mentions = [...new Set(picked.map(entry => entry.botId))];
  if (!reference && draft.revision && !mentions.includes(draft.revision.botId)) throw new Error(REWORK_NEEDS_AUTHOR);
  return {
    content: draft.content.trim(), mentions,
    ...(draft.quote ? { quoteMessageId: draft.quote.id } : {}),
    ...(reference ? { pageReference: { id: reference.id, version: reference.version } }
      : draft.revision ? { revisionOf: draft.revision.id } : {}),
  };
}

/** A stored send is an unresolved outcome: replay its exact payload before accepting any edited draft as new work. */
export function groupSendAttempt(message: GroupMessage | undefined, saved: string | null, requestId: string) {
  let payload: GroupRequest;
  if (saved !== null) {
    let value: unknown;
    try { value = JSON.parse(saved); } catch { throw new Error('待发送消息记录无法读取，请保留草稿并检查本地存储。'); }
    if (!record(value) || typeof value.requestId !== 'string' || !value.requestId || typeof value.content !== 'string'
      || !strings(value.mentions) || (value.quoteMessageId !== undefined && typeof value.quoteMessageId !== 'string')
      || (value.attachmentIds !== undefined && !strings(value.attachmentIds))
      || (value.revisionOf !== undefined && typeof value.revisionOf !== 'string')
      || (value.pageReference !== undefined && !pageReference(value.pageReference))) {
      throw new Error('待发送消息记录无法读取，请保留草稿并检查本地存储。');
    }
    payload = { content: value.content, mentions: value.mentions, requestId: value.requestId,
      ...(value.quoteMessageId ? { quoteMessageId: value.quoteMessageId } : {}),
      ...(strings(value.attachmentIds) && value.attachmentIds.length ? { attachmentIds: value.attachmentIds } : {}),
      ...(typeof value.revisionOf === 'string' ? { revisionOf: value.revisionOf } : {}),
      ...(pageReference(value.pageReference)
        ? { pageReference: { id: value.pageReference.id, version: value.pageReference.version } } : {}) };
  }
  else if (message) payload = { ...message, requestId };
  else throw new Error('待发送消息不存在，请重新核对草稿。');
  const current = Boolean(message && payload.content === message.content && payload.quoteMessageId === message.quoteMessageId
    && JSON.stringify(payload.mentions) === JSON.stringify(message.mentions)
    && JSON.stringify(payload.attachmentIds ?? []) === JSON.stringify(message.attachmentIds ?? [])
    && payload.revisionOf === message.revisionOf
    && payload.pageReference?.id === message.pageReference?.id
    && payload.pageReference?.version === message.pageReference?.version);
  return { payload, current };
}

/**
 * Whether a stored send is old enough that the same draft is the user's new message rather than a retry of it. A record
 * without a time (or unreadable) is kept, so it is still looked up or reported instead of silently dropped.
 */
export function staleGroupSend(saved: string, now: number): boolean {
  let value: unknown;
  try { value = JSON.parse(saved); } catch { return false; }
  return record(value) && typeof value.savedAt === 'number' && !pendingFresh(value.savedAt, now);
}

/**
 * Whether a rejected send was certainly never admitted, so its stored request can go and the draft can be sent anew.
 * A 4xx from the group route qualifies, a replay included: store.once answers an admitted request with its stored
 * result before any check runs, so a replay is refused only when the first try never got in (a quote recalled since,
 * a file gone). A 401 or 403 from device access says nothing about admission (the route never ran), so those keep the
 * request; the only 403 the route itself gives is a mention outside the group.
 */
export function neverAdmitted(status: number, message: string): boolean {
  if (status === 401) return false;
  if (status === 403) return message === GROUP_MENTION_OUTSIDE;
  return status >= 400 && status < 500;
}

/** 继续修改 from a saved group result: the draft starts by @-naming its author, the one member who can rework it. */
export function reworkDraft(draft: GroupDraft, author: Member, result: Omit<Rework, 'botId'>): GroupDraft {
  const named = draft.mentions.some(entry => entry.botId === author.botId);
  const label = `@${author.name}`;
  const next = named ? draft : editGroupDraft(draft, `${label} ${draft.content}`, label.length + 1);
  return {
    ...next,
    mentions: named ? next.mentions : [{ botId: author.botId, name: author.name, start: 0, end: label.length }, ...next.mentions],
    needsMentionSelection: false,
    revision: { ...result, botId: author.botId },
  };
}

/**
 * Who will reply, in order, if the draft were sent now: read from the payload send() would build, so the line can never
 * promise an order the message would not freeze. Nothing when the draft cannot be sent as it is.
 */
export function mentionOrder(
  draft: GroupDraft, everyone: readonly (Member & { status?: BotDefinition['status'] })[], hostId: string, max: number,
): string[] {
  // The host refuses an archived member, so a draft naming one is not sendable as it is.
  const askable = everyone.filter(bot => (bot.status ?? 'active') === 'active');
  let ids: string[];
  try { ids = groupMessage(draft, askable).mentions.filter(id => id !== hostId); } catch { return []; }
  if (ids.length > max) return [];
  return ids.map(id => askable.find(bot => bot.botId === id)?.name ?? '助手');
}
