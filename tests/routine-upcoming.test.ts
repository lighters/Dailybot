import { expect, test } from 'vitest';
import { upcomingRuns } from '../src/routines/schedule.js';

// While setting a plan the user sees when it will actually run, in Shanghai time, before saving it.
const WED_2026_10_21_23_30_SHANGHAI = Date.parse('2026-10-21T15:30:00Z');

test('截止日最后一分钟可列出，上海次日零点不再列出', () => {
  const schedule = { kind: 'interval' as const, intervalMinutes: 5 };
  const end = '2026-12-04';
  expect(upcomingRuns(schedule, Date.parse('2026-12-04T15:54:00Z'), 2, end)).toEqual(['2026-12-04T15:59:00.000Z']);
  expect(upcomingRuns(schedule, Date.parse('2026-12-04T15:55:00Z'), 1, end)).toEqual([]);
});

test('工作日 09:00 从周三深夜起的下三次是周四、周五和下周一', () => {
  const runs = upcomingRuns(
    { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:00'] },
    WED_2026_10_21_23_30_SHANGHAI,
    3
  );
  expect(runs).toEqual(['2026-10-22T01:00:00.000Z', '2026-10-23T01:00:00.000Z', '2026-10-26T01:00:00.000Z']);
});

test('截止日期之后不再列出，一次性计划只列一次', () => {
  const daily = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [0, 1, 2, 3, 4, 5, 6], times: ['09:00'] };
  expect(upcomingRuns(daily, WED_2026_10_21_23_30_SHANGHAI, 5, '2026-10-23')).toEqual([
    '2026-10-22T01:00:00.000Z', '2026-10-23T01:00:00.000Z',
  ]);
  expect(upcomingRuns({ kind: 'once', at: '2026-10-25T02:00:00.000Z' }, WED_2026_10_21_23_30_SHANGHAI, 3)).toEqual([
    '2026-10-25T02:00:00.000Z',
  ]);
  expect(upcomingRuns({ kind: 'once', at: '2026-10-20T02:00:00.000Z' }, WED_2026_10_21_23_30_SHANGHAI, 3)).toEqual([]);
});
