import type { BotMemory, TaskRecord } from './domain.js';

/** Confirmed, user-visible facts a Bot keeps; small on purpose, every entry is shown and editable. */
export const MEMORY_MAX_ENTRIES = 50;
export const MEMORY_MAX_CHARACTERS = 500;
/** "写周报时": when a memory applies; without one it is always used. */
export const MEMORY_WHEN_MAX = 60;
export const MEMORY_FULL_MESSAGE = `每位助手最多保留 ${MEMORY_MAX_ENTRIES} 条记忆，请先删除不再需要的记忆`;

const ASK = /^(?:(?:请|帮我|麻烦你|你)\s*)*(?:记住|记一下|记下来|记下)[:：,，]?\s*(.+)$/su;
const NEGATED = /^(?:(?:请|帮我|麻烦你|你)\s*)*(?:不要|别|不用|无需)\s*记/u;

/** What the user asked to be remembered, when the message is an explicit request and not a question or a refusal. */
export function memoryIntent(prompt: string): string | undefined {
  const value = prompt.trim();
  if (!value || /[?？]$|(?:吗|么)[。！!]?$/u.test(value) || NEGATED.test(value)) return undefined;
  const match = ASK.exec(value);
  if (!match) return undefined;
  const content = match[1].replace(/[。！!]+$/u, '').trim();
  return content || undefined;
}

/** The copy a task keeps of a memory at admission, condition included, so later edits never change it. */
export function frozenMemory(memory: BotMemory): NonNullable<TaskRecord['memoryContext']>[number] {
  const { id, content, revision, when } = memory;
  return when ? { id, content, revision, when } : { id, content, revision };
}
