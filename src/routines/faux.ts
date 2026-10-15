import type { TaskRecord } from '../contracts/domain.js';
import type { RoutineSchedule } from './schedule.js';
import { routineIntent, singleRoutineReference } from './intent.js';
/** Deterministic offline fixture, never used as the real provider's language parser. */
export function fauxRoutineArgs(task: TaskRecord) {
  const action = task.origin !== 'routine' ? routineIntent(task.prompt) : undefined;
  if (!action) return;
  if (action === 'list') return { action };
  const matching = (task.routineContext ?? []).filter(r => task.prompt.includes(r.name));
  const target = matching.length === 1 ? matching[0] : matching.length === 0 && task.routineContext?.length === 1 && singleRoutineReference(task.prompt) ? task.routineContext[0] : undefined;
  if (action !== 'create' && !target) return { question: '请明确要管理哪一个计划；可先说“列出我的例行任务”。' };
  if (action !== 'create' && action !== 'update') return { action, routineId: target!.id, expectedRevision: target!.revision };
  const value = task.prompt;
  let schedule: RoutineSchedule | undefined;
  const interval = value.match(/每(?:隔)?\s*(\d+)\s*(分钟|小时|天)/u);
  const times = [...value.matchAll(/(?:(上午|早上|下午|晚上)\s*)?(\d{1,2})(?:[:：](\d{2})|点(?:(\d{1,2})分|半)?)/gu)].map(m => {
    let hour = Number(m[2]); if (['下午','晚上'].includes(m[1]) && hour < 12) hour += 12;
    return `${String(hour).padStart(2,'0')}:${m[3] ?? m[4]?.padStart(2,'0') ?? (m[0].endsWith('半') ? '30' : '00')}`;
  });
  if (interval) schedule = { kind:'interval', intervalMinutes:Number(interval[1]) * ({分钟:1,小时:60,天:1440}[interval[2]]!) };
  else if (times.length && /明天|后天/u.test(value)) {
    const local = new Date(Date.parse(task.createdAt) + 8 * 3600000); local.setUTCDate(local.getUTCDate() + (value.includes('后天') ? 2 : 1));
    schedule = { kind:'once', at:`${local.toISOString().slice(0,10)}T${times[0]}:00+08:00` };
  } else if (times.length && /每天|每日|工作日|每周/u.test(value)) {
    const week = value.match(/每周([一二三四五六日天])/u);
    schedule = { kind:'calendar', timeZone:'Asia/Shanghai', weekdays: /工作日/u.test(value) ? [1,2,3,4,5] : week ? [{一:1,二:2,三:3,四:4,五:5,六:6,日:0,天:0}[week[1]]!] : [0,1,2,3,4,5,6], times };
  }
  if (!schedule) return { question: '请补充执行时间，例如“每天上午9点”或“每30分钟”；暂未创建或修改计划。' };
  const named = value.match(/(?:名为|叫)[“"「]?([^，,。"”」]{1,40})/u)?.[1]?.trim();
  const work = value.split(/(?:帮我|给我)/u).at(-1)!.replace(/^(?:创建|新建).{0,12}(?:计划|任务)[，,]?/u,'').trim();
  return { action, ...(target && action === 'update' ? { routineId:target.id, expectedRevision:target.revision } : {}),
    name: action === 'update' ? target!.name : named ?? '定时工作', prompt: action === 'update' ? target!.prompt : work || '整理工作', schedule };
}
