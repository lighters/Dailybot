import type { BotMemory, SharedMemory, TaskRecord } from './domain.js';

/** Confirmed, user-visible facts a Bot keeps; small on purpose, every entry is shown and editable. */
export const MEMORY_MAX_ENTRIES = 50;
export const MEMORY_MAX_CHARACTERS = 500;
/** "写周报时": when a memory applies; without one it is always used. */
export const MEMORY_WHEN_MAX = 60;
export const MEMORY_FULL_MESSAGE = `每位助手最多保留 ${MEMORY_MAX_ENTRIES} 条记忆，请先删除不再需要的记忆`;
/** Every task of every assistant carries these, so the list stays as small as one assistant's. */
export const SHARED_MEMORY_MAX_ENTRIES = 50;
export const SHARED_MEMORY_FULL_MESSAGE = `所有助手共用的记忆最多 ${SHARED_MEMORY_MAX_ENTRIES} 条，请先删除不再需要的记忆`;
export const SHARED_MEMORY_KIND = 'shared-memory';

const ASK = /^(?:(?:请|帮我|麻烦你|你)\s*)*(?:记住|记一下|记下来|记下)[:：,，]?\s*(.+)$/su;
const NEGATED = /^(?:(?:请|帮我|麻烦你|你)\s*)*(?:不要|别|不用|无需)\s*记/u;

const SHARED_ASK =
  /^(?:(?:请|帮我|麻烦你?)\s*)*让?\s*(?:所有助手|每个助手|全部助手|各位助手|大家)\s*都?\s*(?:记住|记一下|记下来|记下)[:：,，]?\s*(.+)$/su;
const QUESTION = /[?？]$|(?:吗|么)[。！!]?$/u;
// "大家都记住了" acknowledges; there is nothing in it to keep.
const NOTHING_TO_KEEP = /^(?:了|啦|这个|这一点|这些|它|一下)$/u;

/** What the user asked every assistant to remember ("所有助手都记住……"), when the message says so explicitly. */
export function sharedMemoryIntent(prompt: string): string | undefined {
  const value = prompt.trim();
  if (!value || QUESTION.test(value)) return undefined;
  const content = SHARED_ASK.exec(value)?.[1].replace(/[。！!]+$/u, '').trim();
  return content && !NOTHING_TO_KEEP.test(content) ? content : undefined;
}

/** What the user asked to be remembered, when the message is an explicit request and not a question or a refusal. */
export function memoryIntent(prompt: string): string | undefined {
  const value = prompt.trim();
  if (!value || QUESTION.test(value) || NEGATED.test(value)) return undefined;
  const match = ASK.exec(value);
  if (!match) return undefined;
  const content = match[1].replace(/[。！!]+$/u, '').trim();
  return content && !NOTHING_TO_KEEP.test(content) ? content : undefined;
}

type FrozenMemory = NonNullable<TaskRecord['memoryContext']>[number];

/** The copy a task keeps of a memory at admission, condition included, so later edits never change it. */
export function frozenMemory(memory: BotMemory | SharedMemory): FrozenMemory {
  const { id, content, revision, when } = memory;
  return when ? { id, content, revision, when } : { id, content, revision };
}

/** What a task of this assistant remembers: the shared memories first, then its own. */
export function frozenMemories(shared: readonly SharedMemory[], own: readonly BotMemory[]): FrozenMemory[] {
  return [...shared.map(memory => ({ ...frozenMemory(memory), shared: true as const })), ...own.map(frozenMemory)];
}

