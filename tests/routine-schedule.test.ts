import { expect, test } from 'vitest';
import { describeSchedule, nextOccurrence, validateSchedule } from '../src/routines/schedule.js';

test('calendar uses Shanghai weekdays and strictly future multi-time occurrences', () => {
  const schedule = validateSchedule({ kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [5, 1, 2, 3, 4, 1], times: ['18:00', '09:00', '09:00'] });
  expect(describeSchedule(schedule)).toBe('工作日 09:00、18:00（上海时间）');
  expect(nextOccurrence(schedule, Date.parse('2026-10-16T08:59:00+08:00'))).toBe('2026-10-16T01:00:00.000Z');
  expect(nextOccurrence(schedule, Date.parse('2026-10-16T09:00:00+08:00'))).toBe('2026-10-16T10:00:00.000Z');
  expect(nextOccurrence(schedule, Date.parse('2026-10-16T18:00:00+08:00'))).toBe('2026-10-19T01:00:00.000Z');
});
test('daily crosses month/year boundaries and once expires after firing', () => {
  const daily = validateSchedule({ kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [0, 1, 2, 3, 4, 5, 6], times: ['00:05'] });
  expect(nextOccurrence(daily, Date.parse('2026-12-31T23:59:00+08:00'))).toBe('2026-12-31T16:05:00.000Z');
  const once = validateSchedule({ kind: 'once', at: '2026-12-31T23:59:00+08:00' });
  expect(nextOccurrence(once, Date.parse('2026-12-31T23:58:00+08:00'))).toBe('2026-12-31T15:59:00.000Z');
  expect(nextOccurrence(once, Date.parse('2026-12-31T23:59:00+08:00'))).toBeUndefined();
  expect(nextOccurrence(once, Date.parse('2027-01-01T00:00:00+08:00'))).toBeUndefined();
});
test('invalid intervals, weekdays, zones, times and ambiguous once timestamps are rejected', () => {
  for (const value of [null, { kind: 'interval', intervalMinutes: 4 }, { kind: 'interval', intervalMinutes: 5.5 },
    { kind: 'calendar', timeZone: 'UTC', weekdays: [1], times: ['09:00'] },
    { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [], times: ['09:00'] },
    { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [7], times: ['09:00'] },
    { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1], times: ['24:00'] },
    { kind: 'once', at: '2026-10-13 09:00' }, { kind: 'once', at: '2026-02-30T09:00:00Z' }]) expect(() => validateSchedule(value)).toThrow();
  const interval = validateSchedule({ kind: 'interval', intervalMinutes: 5 });
  expect(nextOccurrence(interval, 0)).toBe('1970-01-01T00:05:00.000Z');
});
