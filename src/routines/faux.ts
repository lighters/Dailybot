import type { TaskRecord } from '../contracts/domain.js';
import type { RoutineSchedule } from './schedule.js';
import { routineIntent, singleRoutineReference } from './intent.js';
import { MAIL_TRIGGER_SOURCE } from './mail-trigger.js';

const MAIL_ARRIVES = /邮件.{0,4}(?:一到|到了|来了|到达)/u;

/**
 * "…的邮件一到，就…": a mail-triggered plan. The folder is the one the prompt names (「Archive」文件夹), else the
 * assistant's first granted mail folder, else INBOX; a +tag in the prompt becomes the recipient filter.
 */
function fauxMailRoutineArgs(task: TaskRecord) {
  const value = task.prompt;
  if (!MAIL_ARRIVES.test(value)) return;
  const named = value.match(/[「“"]([^」”"]{1,60})[」”"]\s*文件夹/u)?.[1];
  const granted = task.connectorGrants?.find(grant => grant.connectorId === MAIL_TRIGGER_SOURCE)?.resources[0];
  const to = value.match(/\+[A-Za-z0-9_.-]+/u)?.[0];
  const trigger = { mailbox: named ?? granted ?? 'INBOX', ...(to ? { to } : {}) };
  const target = (task.routineContext ?? []).find(routine => value.includes(routine.name));
  if (target && routineIntent(value) === 'update') {
    return { action: 'update', routineId: target.id, expectedRevision: target.revision, trigger, instruction: value };
  }
  const work = value.split(/[，,]\s*(?:就|再)?/u).at(-1)!.replace(/^就/u, '').trim();
  return { action: 'create', name: '邮件纪要', prompt: work || '整理新邮件', trigger, instruction: value };
}

/** Deterministic offline fixture, never used as the real provider's language parser. */
export function fauxRoutineArgs(task: TaskRecord) {
  if (task.origin === 'routine') return;

  if (/(?:不要|别|不必|无需).{0,8}(?:创建|新建|设置|安排).{0,12}(?:计划|定时|任务)/u.test(task.prompt)) {
    return {
      action: 'create',
      name: '临时计划',
      prompt: '设置',
      schedule: { kind: 'interval' as const, intervalMinutes: 60 },
      instruction: '不要创建计划',
    };
  }

  const mail = fauxMailRoutineArgs(task);
  if (mail) return mail;

  let action = routineIntent(task.prompt);
  let isEnglish = false;
  if (!action && /\b(?:schedule|reminder|routine|standup)\b/i.test(task.prompt)) {
    action = 'create';
    isEnglish = true;
  }

  if (!action) return;
  if (action === 'list') return { action, instruction: task.prompt };

  const matching = (task.routineContext ?? []).filter(r => task.prompt.includes(r.name));
  const target = matching.length === 1
    ? matching[0]
    : matching.length === 0 && task.routineContext?.length === 1 && singleRoutineReference(task.prompt)
      ? task.routineContext[0]
      : undefined;

  if (action !== 'create' && !target) return { question: '请明确要管理哪一个计划；可先说“列出我的例行任务”。' };
  if (action !== 'create' && action !== 'update') {
    return { action, routineId: target!.id, expectedRevision: target!.revision, instruction: task.prompt };
  }

  const value = task.prompt;
  let schedule: RoutineSchedule | undefined;

  if (isEnglish) {
    const times = [...value.matchAll(/(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/gi)].map(m => {
      let hour = Number(m[1]);
      const isPm = m[3]?.toLowerCase() === 'pm';
      const isAm = m[3]?.toLowerCase() === 'am';
      if (isPm && hour < 12) hour += 12;
      if (isAm && hour === 12) hour = 0;
      return `${String(hour).padStart(2, '0')}:${m[2] ?? '00'}`;
    });
    const weekdays = /\bweekday\b/i.test(value) ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
    schedule = {
      kind: 'calendar',
      timeZone: 'Asia/Shanghai',
      weekdays,
      times: times.length ? times : ['09:00'],
    };
    const work = value.replace(/^.*?\bto\s+/i, '').trim() || 'standup';
    return {
      action,
      name: 'Standup',
      prompt: work,
      schedule,
      instruction: task.prompt,
    };
  }

  const interval = value.match(/每(?:隔)?\s*(\d+)\s*(分钟|小时|天)/u);
  const times = [...value.matchAll(/(?:(上午|早上|下午|晚上)\s*)?(\d{1,2})(?:[:：](\d{2})|点(?:(\d{1,2})分|半)?)/gu)].map(m => {
    let hour = Number(m[2]);
    if (['下午', '晚上'].includes(m[1]) && hour < 12) hour += 12;
    return `${String(hour).padStart(2, '0')}:${m[3] ?? m[4]?.padStart(2, '0') ?? (m[0].endsWith('半') ? '30' : '00')}`;
  });

  if (interval) schedule = { kind: 'interval', intervalMinutes: Number(interval[1]) * ({ 分钟: 1, 小时: 60, 天: 1440 }[interval[2]]!) };
  else if (times.length && /明天|后天/u.test(value)) {
    const local = new Date(Date.parse(task.createdAt) + 8 * 3600000);
    local.setUTCDate(local.getUTCDate() + (value.includes('后天') ? 2 : 1));
    schedule = { kind: 'once', at: `${local.toISOString().slice(0, 10)}T${times[0]}:00+08:00` };
  } else if (times.length && /每天|每日|工作日|每周/u.test(value)) {
    const week = value.match(/每周([一二三四五六日天])/u);
    schedule = {
      kind: 'calendar',
      timeZone: 'Asia/Shanghai',
      weekdays: /工作日/u.test(value)
        ? [1, 2, 3, 4, 5]
        : week
          ? [{ 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }[week[1]]!]
          : [0, 1, 2, 3, 4, 5, 6],
      times,
    };
  }

  if (!schedule) return { question: '请补充执行时间，例如“每天上午9点”或“每30分钟”；暂未创建或修改计划。' };
  const named = value.match(/(?:名为|叫)[“"「]?([^，,。"”」]{1,40})/u)?.[1]?.trim();
  const work = value
    .split(/(?:帮我|给我)/u)
    .at(-1)!
    .replace(/^(?:创建|新建).{0,12}(?:计划|任务)[，,]?/u, '')
    .trim();

  return {
    action,
    ...(target && action === 'update' ? { routineId: target.id, expectedRevision: target.revision } : {}),
    name: action === 'update' ? target!.name : named ?? '定时工作',
    prompt: action === 'update' ? target!.prompt : work || '整理工作',
    schedule,
    instruction: task.prompt,
  };
}
