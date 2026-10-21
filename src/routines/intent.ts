import { blockedByGuard } from '../bots/action-guard.js';
import { ZH_NEGATION_WORDS } from '../bots/negation.js';

export type RoutineAction = 'create' | 'list' | 'pause' | 'resume' | 'update' | 'delete';
export function singleRoutineReference(prompt:string):boolean {
  const value=prompt.trim().replace(/^(?:(?:请|帮我|麻烦你|给我)\s*)+/u,'');
  return /^(?:暂停|恢复|删除|修改|调整|停止|停用|启用|移除|取消)(?:(?:这个|那个|该|刚才的|刚刚的)?(?:计划|定时任务|例行任务|提醒|routine)|它)(?:一下|吧)?[。！!]?$/iu.test(value)
    || /^(?:把)?(?:这个|那个|该|刚才的|刚刚的)(?:计划|定时任务|例行任务|提醒|routine)(?:改到|改成|改为|暂停|恢复|删除)/iu.test(value);
}
/** Capability admission only; the real provider extracts structured schedule/tool arguments. */
export function routineIntent(prompt: string): RoutineAction | undefined {
  const action = detectRoutineAction(prompt);
  // The guard judges the action actually asked for: "创建…，不要修改其他计划" is still a create.
  if (!action || blockedByGuard(`routine.${action}`, prompt)) return;
  return action;
}

const NEGATED_CLAUSE = new RegExp(`${ZH_NEGATION_WORDS}[^。，,；;！!？?\\n]*`, 'gu');

function detectRoutineAction(prompt: string): RoutineAction | undefined {
  const value = prompt.trim();
  const target = /(?:计划|定时|例行|routine|提醒)/iu.test(value);
  const command = /^(?:(?:请|帮我|麻烦你)\s*)*(?:暂停|恢复|删除|修改|调整)/u.test(value);
  if (target && /(?:有哪些|列出|查看|看看|显示|列一下|有什么)/u.test(value)) return 'list';
  const question = /[?？]|(?:吗|么)[。！!]?$/u.test(value);
  if(question) return;
  if (!question && /^(?:(?:请|帮我|麻烦你)\s*)*(?:创建|新建|设置|安排).{0,40}(?:计划|定时|例行|routine|提醒)/iu.test(value)) return 'create';
  // A clause the user negates ("不要修改其他计划") names what must not happen, not the action asked for.
  const actionText = value
    .replace(/(?:保持|仍然|仍保持)(?:为|是)?暂停(?:状态)?/gu, '')
    .replace(NEGATED_CLAUSE, '');
  const update = /(?:修改|调整|改成|改为|改到|改一下|更改)/u.test(actionText);
  if ((target || command || /每天|工作日|每周/u.test(value)) && update) return 'update';
  if ((target || command) && /(?:暂停|先停|停用|停止)/u.test(actionText)) return 'pause';
  if ((target || command) && /(?:恢复|继续执行|启用|重新开启)/u.test(actionText)) return 'resume';
  const remove = /(?:删除|移除|取消这个计划|取消.{0,20}(?:定时|计划|提醒))/u.test(actionText);
  if ((target || command) && remove) return 'delete';
  if (/[?？]|(?:吗|么)[。！!]?$/u.test(value)) return;
  if (/(?:创建|新建|设置|安排).{0,20}(?:计划|定时|例行|routine|提醒)/iu.test(value)) return 'create';
  if (/(?:每天|每日|每个?工作日|每周[一二三四五六日天]|每(?:隔)?\s*\d+\s*(?:分钟|小时|天)|明天|后天).{0,80}(?:帮我|给我|提醒|准备|整理|检查|汇总|执行|发送|生成)/u.test(value)) return 'create';
}
