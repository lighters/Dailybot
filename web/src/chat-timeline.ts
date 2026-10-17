/** Chat days follow the same Asia/Shanghai calendar as budgets and routines. */
const CHAT_TIME_ZONE = 'Asia/Shanghai';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Distance from the bottom within which the chat keeps following new content. */
export const NEAR_BOTTOM_PX = 80;

const dayParts = new Intl.DateTimeFormat('en-CA', { timeZone: CHAT_TIME_ZONE, year: 'numeric', month: 'numeric', day: 'numeric' });

function calendarDay(value: Date): { year: number; month: number; day: number } {
  const parts = Object.fromEntries(dayParts.formatToParts(value).map(part => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) };
}

export function dayKey(iso: string): string {
  const { year, month, day } = calendarDay(new Date(iso));
  return `${year}-${month}-${day}`;
}

export function dayLabel(iso: string, now: Date): string {
  const target = calendarDay(new Date(iso));
  const key = dayKey(iso);
  if (key === dayKey(now.toISOString())) return '今天';
  if (key === dayKey(new Date(now.getTime() - DAY_MS).toISOString())) return '昨天';
  const monthDay = `${target.month}月${target.day}日`;
  return target.year === calendarDay(now).year ? monthDay : `${target.year}年${monthDay}`;
}

export function isNearBottom(box: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX;
}
