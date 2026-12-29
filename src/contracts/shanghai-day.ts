/** Product calendar, shared by reminders, dated facts and temporary notes. */
export function shanghaiDay(now = new Date()) {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function isShanghaiDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(value + 'T00:00:00+08:00');
  return Number.isFinite(date.getTime()) && shanghaiDay(date) === value;
}
