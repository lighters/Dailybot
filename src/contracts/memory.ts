import type { BotMemory, SharedMemory, TaskRecord } from './domain.js';
import { isShanghaiDay, shanghaiDay } from './shanghai-day.js';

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

export type MemoryLayer =
  | { kind: 'profile' }
  | { kind: 'fact'; on: string }
  | { kind: 'temporary'; until: string };

export function currentMemory(memory: Pick<BotMemory, 'layer'>, day = shanghaiDay()): boolean {
  if (!memory.layer || memory.layer.kind === 'profile') return true;
  if (memory.layer.kind === 'fact') return isShanghaiDay(memory.layer.on) && memory.layer.on <= day;
  return memory.layer.kind === 'temporary' && isShanghaiDay(memory.layer.until) && memory.layer.until >= day;
}

// A time-limited exception is never sufficient authority for a standing preference or a recurring change.
export function currentRequestOnly(prompt: string) {
  if (/从(?:这|本)一?(?:次|周|星期|月)(?:开始|起|以后)/u.test(prompt)) return false;
  return /(?:这一次|这次|本次|这一回|这回|本轮|这周|本周|这个星期|这星期|临时|仅限今天|只(?:在|对)?今天)/u.test(prompt)
    || /\b(?:just (?:this time|for today)|this (?:time|week) only)\b/iu.test(prompt);
}

const ASK = /^(?:(?:请|帮我|麻烦你|你)\s*)*(?:记住|记一下|记下来|记下)[:：,，]?\s*(.+)$/su;
const NEGATED = /^(?:(?:请|帮我|麻烦你|你)\s*)*(?:不要|别|不用|无需)\s*记/u;

// Only the assistants named as such: "大家" is usually the people around the user ("让大家记住周五开会").
const SHARED_ASK =
  /^(?:(?:请|帮我|麻烦你?)\s*)*让?\s*(?:所有助手|每个助手|全部助手|各位助手)\s*都?\s*(?:记住|记一下|记下来|记下)[:：,，]?\s*(.+)$/su;
const QUESTION = /[?？]$|(?:吗|么)[。！!]?$/u;
// "所有助手都记住了" acknowledges; there is nothing in it to keep.
const NOTHING_TO_KEEP = /^(?:了|啦|这个|这一点|这些|它|一下)$/u;

/** What the user asked every assistant to remember ("所有助手都记住……"), when the message says so explicitly. */
export function sharedMemoryIntent(prompt: string): string | undefined {
  const value = prompt.trim();
  if (!value || QUESTION.test(value) || currentRequestOnly(value)) return undefined;
  const content = SHARED_ASK.exec(value)?.[1].replace(/[。！!]+$/u, '').trim();
  return content && !NOTHING_TO_KEEP.test(content) ? content : undefined;
}

/** What the user asked to be remembered, when the message is an explicit request and not a question or a refusal. */
export function memoryIntent(prompt: string): string | undefined {
  const value = prompt.trim();
  if (!value || QUESTION.test(value) || NEGATED.test(value) || currentRequestOnly(value)) return undefined;
  const match = ASK.exec(value);
  if (!match) return undefined;
  const content = match[1].replace(/[。！!]+$/u, '').trim();
  return content && !NOTHING_TO_KEEP.test(content) ? content : undefined;
}

type FrozenMemory = NonNullable<TaskRecord['memoryContext']>[number];

/** The copy a task keeps of a memory at admission, condition included, so later edits never change it. */
function frozenMemory(memory: BotMemory | SharedMemory): FrozenMemory {
  const { id, content, revision, when, layer } = memory;
  return { id, content, revision, ...(when ? { when } : {}), ...(layer ? { layer: { ...layer } } : {}) };
}

/** What a task of this assistant remembers: the shared memories first, then its own. */
export function frozenMemories(shared: readonly SharedMemory[], own: readonly BotMemory[], now = new Date()): FrozenMemory[] {
  const today = shanghaiDay(now);
  const active = (memory: SharedMemory) => currentMemory(memory, today);
  return [
    ...shared.filter(active).map(memory => ({ ...frozenMemory(memory), shared: true as const })),
    ...own.filter(active).map(frozenMemory),
  ];
}

// What another AI says it remembers, pasted in Settings → 记忆. A line that looks like a password, a key, a card or an
// ID number is dropped and counted, never offered: those do not belong in a memory every assistant carries.
const SECRET_WORDS =
  /密码|口令|私钥|卡号|银行卡|信用卡|身份证|护照|PIN码|\b(?:pass(?:word|wd)?|pwd|pin|api[ _-]?key)\b|\b(?:secret|token)\b\s*[:：=]/iu;
const KEY_SHAPES = /\bAKIA[0-9A-Z]{16}\b|\beyJ[\w-]+\.[\w-]+\.|\b(?:sk|ghp|gho|xox[bp])[-_][\w-]{16,}|\b\d{17}[\dXx]\b/u;
const DIGIT_RUN = /\d(?:[ -]?\d){12,18}/gu;

/** A 13–19 digit run that passes the Luhn check, as card numbers do; order numbers and dates mostly do not. */
function cardNumber(line: string): boolean {
  return [...line.matchAll(DIGIT_RUN)].some(([run]) => {
    const digits = run.replace(/\D/gu, '');
    if (digits.startsWith('0')) return false;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let digit = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
      sum += digit;
    }
    return sum % 10 === 0;
  });
}

const looksSecret = (line: string) => SECRET_WORDS.test(line) || KEY_SHAPES.test(line) || cardNumber(line);
const LIST_MARK = /^(?:[-*•·]|\d+[.)、]|[（(]\d+[）)])\s*/u;

/** One candidate per pasted line, without list marks, headings, secrets, duplicates or over-long lines. */
export function memoryImportLines(pasted: string, existing: readonly string[]) {
  const seen = new Set(existing.map(line => line.trim()));
  const items: string[] = [];
  const dropped = { secrets: 0, duplicates: 0, tooLong: 0 };
  for (const raw of pasted.split(/\r?\n/u)) {
    const line = raw.trim().replace(LIST_MARK, '').trim();
    if (!line || /[:：]$/u.test(line)) continue;
    if (looksSecret(line)) dropped.secrets++;
    else if (line.length > MEMORY_MAX_CHARACTERS) dropped.tooLong++;
    else if (seen.has(line)) dropped.duplicates++;
    else {
      seen.add(line);
      items.push(line);
    }
  }
  return { items, dropped };
}
