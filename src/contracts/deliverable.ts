import type { PageFacts } from './page-facts.js';

/** Replies at least this long read as a piece of work rather than a chat turn. */
const DELIVERABLE_MIN_CHARACTERS = 400;
const MIN_LIST_ITEMS = 3;
const TITLE_MAX_CHARACTERS = 40;

const HEADING = /^#{1,3}\s+(.+)$/mu;
// The separator row of a table needs a pipe; a bare "---" is only a divider.
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*\|/mu;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.、)])\s+\S/gmu;

// A heuristic, not a model judgement: structure or length marks something worth keeping.
export function isDeliverable(text: string): boolean {
  if (text.length >= DELIVERABLE_MIN_CHARACTERS) return true;
  if (HEADING.test(text) || TABLE_RULE.test(text)) return true;
  return (text.match(LIST_ITEM)?.length ?? 0) >= MIN_LIST_ITEMS;
}

// A title is shown and used as a file name, so emphasis, code and link syntax are not part of it.
function plainTitle(line: string): string {
  return line
    .replace(/^#{1,6}\s+/u, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/(\*\*|__|`)/gu, '')
    .trim();
}

export function deliverableTitle(text: string): string {
  const heading = HEADING.exec(text)?.[1]?.trim();
  const line = plainTitle(heading ?? text.split('\n').find(row => row.trim())?.trim() ?? '') || '成果';
  // Cut by code point: half an emoji is not a valid file name.
  const characters = Array.from(line);
  return characters.length > TITLE_MAX_CHARACTERS ? `${characters.slice(0, TITLE_MAX_CHARACTERS).join('')}…` : line;
}

const FILE_NAME_FALLBACK = 'Dailybot 成果';
const FILE_NAME_MAX_CHARACTERS = 60;
const SHANGHAI_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

/** "<标题>[-第N版]-YYYYMMDD.md", safe on macOS and Windows; the date is the Shanghai day the result was saved. */
export function deliverableFileName(title: string, version: number, savedAt: Date): string {
  const cleaned = title
    .replace(/…$/u, '')
    .replace(/[\\/:*?"<>|：\r\n\t]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const base = Array.from(cleaned).slice(0, FILE_NAME_MAX_CHARACTERS).join('') || FILE_NAME_FALLBACK;
  const day = SHANGHAI_DAY.format(savedAt).replaceAll('-', '');
  return `${base}${version > 1 ? `-第${version}版` : ''}-${day}.md`;
}

/**
 * A result the user can find again. One record per task reply; a reply made by 继续修改 on an earlier result is the
 * next version of the same root. The id is derived from the task so the record can be rebuilt from history.
 */
export interface Deliverable {
  id: string; botId: string; taskId: string; title: string; version: number; rootId: string; previousId?: string; createdAt: string;
  /** Removing from the workspace preserves the reply, version chain and the user's choice across backfill. */
  excluded?: boolean;
  /** The current saved selection came from the plan's explicit opt-in. Cleared on manual selection. */
  savedByRoutine?: true;
  /** Explicitly published immutable Markdown, separate from the task's eventual conversational reply. */
  page?: { content: string; simulated?: boolean };
  /** The reply it was made from stopped at the output cap; the result is incomplete however it was saved. */
  truncated?: true;
  /** Said in this group; only saved by the user, and not continued (继续修改) from a chat. */
  groupId?: string;
}
export type DeliverableListing = Deliverable & { botName: string; groupName?: string; facts?: PageFacts };

export type DeliveryEdition = Pick<Deliverable, 'id' | 'title' | 'rootId' | 'version'>;
export interface DeliveryPeriod {
  routineId: string;
  routineName: string;
  /** Periods are ordered by original admission. A later edit never creates a new period. */
  startedAt: string;
  previous?: DeliveryEdition & { taskId: string; startedAt: string };
}
export type DeliveryComparison = Required<DeliveryPeriod>;
export const GROUP_RESULT_NOT_REVISABLE = '群聊里的成果请在那个群里继续修改';
export const DELIVERABLE_LIST_LIMIT = 50;
export const DELIVERABLE_SELECTIONS = ['saved', 'candidate'] as const;
export type DeliverableSelection = typeof DELIVERABLE_SELECTIONS[number];

export function deliverableId(taskId: string): string {
  return `dlv:${taskId}`;
}
