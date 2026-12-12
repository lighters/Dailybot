import { AppError, type TaskRecord } from '../contracts/domain.js';

export type RoutineSchedule =
  | { kind: 'interval'; intervalMinutes: number }
  | { kind: 'calendar'; timeZone: 'Asia/Shanghai'; weekdays: number[]; times: string[] }
  | { kind: 'once'; at: string };
export type Schedule = RoutineSchedule;
const DAY = 86400000;
const SHANGHAI_OFFSET = 8 * 3600000;
export const SHANGHAI_DATE_CHARACTERS = 10;
export const ROUTINE_INTERVAL_MIN = 5;
export const ROUTINE_INTERVAL_MAX = 43200;
export const ROUTINE_WEEKDAY_MAX = 6;
/** Validate and canonicalize user input without reading the wall clock. */
export function validateSchedule(value: unknown): RoutineSchedule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError('计划时间无效');
  const schedule = value as Record<string, unknown>;
  if (schedule.kind === 'interval') {
    const intervalMinutes = schedule.intervalMinutes;
    if (
      typeof intervalMinutes !== 'number'
      || !Number.isInteger(intervalMinutes)
      || intervalMinutes < ROUTINE_INTERVAL_MIN
      || intervalMinutes > ROUTINE_INTERVAL_MAX
    ) {
      throw new AppError('执行间隔应为 5 分钟至 30 天');
    }
    return { kind: 'interval', intervalMinutes };
  }
  if (schedule.kind === 'calendar') {
    if (schedule.timeZone !== 'Asia/Shanghai') throw new AppError('目前仅支持 Asia/Shanghai 时区');
    if (
      !Array.isArray(schedule.weekdays)
      || !schedule.weekdays.length
      || !schedule.weekdays.every(d => Number.isInteger(d) && d >= 0 && d <= ROUTINE_WEEKDAY_MAX)
    ) {
      throw new AppError('请选择有效的星期（0 至 6）');
    }
    if (!Array.isArray(schedule.times) || !schedule.times.length || schedule.times.length > 24 || !schedule.times.every(t => typeof t === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t))) throw new AppError('时间应为 HH:mm，可设置 1 至 24 个时间');
    return { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [...new Set(schedule.weekdays as number[])].sort((a, b) => a - b), times: [...new Set(schedule.times as string[])].sort() };
  }
  if (schedule.kind === 'once') {
    if (typeof schedule.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(schedule.at) || !Number.isFinite(Date.parse(schedule.at))) throw new AppError('一次性任务需要带时区的 ISO 日期时间');
    // Reject impossible civil dates that Date.parse would silently normalize.
    const day = schedule.at.slice(0, SHANGHAI_DATE_CHARACTERS);
    const [year, month, date] = day.split('-').map(Number);
    const civil = new Date(Date.UTC(year, month - 1, date));
    if (civil.toISOString().slice(0, SHANGHAI_DATE_CHARACTERS) !== day) throw new AppError('一次性任务日期无效');
    return { kind: 'once', at: new Date(schedule.at).toISOString() };
  }
  throw new AppError('不支持的计划时间类型');
}
/** Next occurrence is strictly after the supplied instant; missed runs coalesce. */
export function nextOccurrence(value: RoutineSchedule, afterMs: number): string | undefined {
  if (!Number.isFinite(afterMs)) throw new AppError('计划参考时间无效');
  const schedule = validateSchedule(value);
  if (schedule.kind === 'interval') return new Date(afterMs + schedule.intervalMinutes * 60000).toISOString();
  if (schedule.kind === 'once') return Date.parse(schedule.at) > afterMs ? schedule.at : undefined;
  const localDay = Math.floor((afterMs + SHANGHAI_OFFSET) / DAY) * DAY;
  for (let offset = 0; offset <= 7; offset++) {
    const day = localDay + offset * DAY;
    if (!schedule.weekdays.includes(new Date(day).getUTCDay())) continue;
    for (const time of schedule.times) {
      const [hours, minutes] = time.split(':').map(Number);
      const instant = day + hours * 3600000 + minutes * 60000 - SHANGHAI_OFFSET;
      if (instant > afterMs) return new Date(instant).toISOString();
    }
  }
  throw new AppError('无法计算下次计划时间');
}
/** A stop records 'cancelled' before the runtime has actually finished. Keep this plan's slot until it settles. */
export function routineRunBusy(task?: Pick<TaskRecord, 'status' | 'cancellationPending'>): boolean {
  return task?.status === 'queued' || task?.status === 'running' || task?.cancellationPending === true;
}
/** Set on a scheduled plan when a due time came while its last run was still going; the plan page shows it as is. */
export const PREVIOUS_STILL_RUNNING = '上一次运行还没结束（可能在等你确认命令），这次到点没有运行；可以在聊天里停止上一次运行';
/** The instant an end date (YYYY-MM-DD, last day included) is over: midnight after it, Shanghai time. */
export const untilEnds = (until: string) => Date.parse(`${until}T00:00:00+08:00`) + DAY;
/** The next few runs after `fromMs`, stopping at the end date; what the plan form previews before saving. */
export function upcomingRuns(value: RoutineSchedule, fromMs: number, count: number, until?: string): string[] {
  const end = until ? untilEnds(until) : Infinity;
  const runs: string[] = [];
  for (let after = fromMs; runs.length < count;) {
    const next = nextOccurrence(value, after);
    if (!next || Date.parse(next) >= end) break;
    runs.push(next);
    after = Date.parse(next);
  }
  return runs;
}
export function describeSchedule(value: RoutineSchedule): string {
  const schedule = validateSchedule(value);
  if (schedule.kind === 'interval') return `每 ${schedule.intervalMinutes} 分钟`;
  if (schedule.kind === 'once') return `一次性 · ${new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(schedule.at))}（上海时间）`;
  const days = schedule.weekdays.length === 7 ? '每天' : schedule.weekdays.join(',') === '1,2,3,4,5' ? '工作日' : schedule.weekdays.map(d => ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d]).join('、');
  return `${days} ${schedule.times.join('、')}（上海时间）`;
}
