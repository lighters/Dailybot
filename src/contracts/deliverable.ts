/** Replies at least this long read as a piece of work rather than a chat turn. */
const DELIVERABLE_MIN_CHARACTERS = 400;
const MIN_LIST_ITEMS = 3;
const TITLE_MAX_CHARACTERS = 40;

const HEADING = /^#{1,3}\s+(.+)$/mu;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}/mu;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.、)])\s+\S/gmu;

// A heuristic, not a model judgement: structure or length marks something worth keeping.
export function isDeliverable(text: string): boolean {
  if (text.length >= DELIVERABLE_MIN_CHARACTERS) return true;
  if (HEADING.test(text) || TABLE_RULE.test(text)) return true;
  return (text.match(LIST_ITEM)?.length ?? 0) >= MIN_LIST_ITEMS;
}

export function deliverableTitle(text: string): string {
  const heading = HEADING.exec(text)?.[1]?.trim();
  const line = heading ?? text.split('\n').find(row => row.trim())?.trim() ?? '成果';
  return line.length > TITLE_MAX_CHARACTERS ? `${line.slice(0, TITLE_MAX_CHARACTERS)}…` : line;
}

/**
 * A result the user can find again. One record per task reply; a reply made by 继续修改 on an earlier result is the
 * next version of the same root. The id is derived from the task so the record can be rebuilt from history.
 */
export interface Deliverable {
  id: string; botId: string; taskId: string; title: string; version: number; rootId: string; previousId?: string; createdAt: string;
}
export type DeliverableListing = Deliverable & { botName: string };

export function deliverableId(taskId: string): string {
  return `dlv:${taskId}`;
}
