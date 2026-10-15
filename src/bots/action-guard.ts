import type { RoutineAction } from '../routines/intent.js';
import { routineIntent } from '../routines/intent.js';
import { explicitBotCreation } from './creation-intent.js';
import { delegationIntent } from './delegation-intent.js';

export type GuardedAction =
  | 'create_bot'
  | 'routine.create'
  | 'routine.update'
  | 'routine.pause'
  | 'routine.resume'
  | 'routine.delete'
  | 'routine.list'
  | 'delegate';

export type GuardDecision =
  | { kind: 'execute' }
  | { kind: 'propose' }
  | { kind: 'reject'; reason: string };

const EN_NEGATION =
  /\b(don'?t|do not|never|no need to|without)\b.{0,20}\b(create|schedule|set up|remind|delegate|hand|assign|make)\b/iu;
const EN_INQUIRY =
  /^(?:how|why|what|explain|translate|summari[sz]e|can you explain)\b/iu;
const ZH_ACTION_NEGATION =
  /(?:不要|别|不必|无需|先不|不需要|不用|禁止).{0,8}(?:创建|新建|建立|设置|安排|启动|暂停|恢复|修改|删除|停止|停用|取消|移除|真的|实际|让|交给|转交|委派|委托)/u;
const ZH_ADVICE_ONLY =
  /(?:仅|只|先|只是|仅是).{0,8}(?:方案|建议|解释|说明|草稿|示例|举例|例子|引用|假设)/u;
const ZH_DIRECTIVE_PREFIX =
  /^(?:(?:请|帮我|麻烦你|给我)\s*)+/u;
const ZH_DISCUSS =
  /^(?:翻译|润色|解释|总结|概括|转述|分析|举例|如何|怎么设置|讨论|为什么|为何)/u;
const ZH_STRONG_DELEGATION =
  /^(?:(?:请|麻烦你|麻烦|帮我|为我|现在)\s*)*(?:让|交给|转交给|委派给|委托给)\s*(?:「[^」]+」|“[^”]+”|"[^"]+")\s*(?:负责\s*)?[:：]/u;

export function instructionBound(prompt: string, instruction: string): boolean {
  const normPrompt = prompt
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase();
  const normInst = instruction
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase();
  if (normInst.length < 2) {
    return false;
  }
  return normPrompt.includes(normInst);
}

export function blockedByGuard(action: GuardedAction, prompt: string): string | undefined {
  const value = prompt.trim();
  const strongTarget = ZH_STRONG_DELEGATION.test(value);

  if (EN_NEGATION.test(value)) {
    return '用户明确要求不执行该操作';
  }

  if (EN_INQUIRY.test(value)) {
    return '这是提问、说明或翻译请求，不执行配置';
  }

  if (ZH_ACTION_NEGATION.test(value) || ZH_ADVICE_ONLY.test(value)) {
    return '用户明确要求不执行该操作';
  }

  if (action.startsWith('routine.')) {
    if (
      /(?:暂停|取消|停止).{0,8}(?:当前任务|正在执行的任务|这次任务)/u.test(value) &&
      !/计划|定时|例行/u.test(value)
    ) {
      return '这是针对当前任务的操作，不是例行任务';
    }
  }

  const directive = value.replace(ZH_DIRECTIVE_PREFIX, '');
  if (ZH_DISCUSS.test(directive)) {
    return '这是讨论、解释或翻译请求，不执行配置';
  }

  if (action === 'create_bot') {
    const headline = value.split(/[，,。\n]/u)[0];
    if (/(?:如何|怎么|是否|能不能|什么条件|哪些条件|需要什么|需要哪些|多少钱|会收费)/u.test(headline)) {
      return '这是咨询或疑问句式，不执行配置';
    }
  }

  if (action === 'delegate' && !strongTarget) {
    if (/(?:会不会|是否|能否|可否).{0,8}(?:麻烦|合适|可以|可行)(?:[?？。！!]|$)/u.test(value)) {
      return '这是征求意见或讨论，不执行交办';
    }
  }

  if (!strongTarget) {
    if (/[?？]\s*$/u.test(value) || /(?:吗|么|好吗|好不好|行不行|怎么样|呢)[。！!]?$/u.test(value)) {
      return '这是提问或疑问句式，不直接执行';
    }
  }

  return undefined;
}

export function decideAction(
  action: GuardedAction,
  prompt: string,
  instruction: string
): GuardDecision {
  if (!instructionBound(prompt, instruction)) {
    return { kind: 'reject', reason: '动作指令必须摘自本轮用户消息' };
  }

  const guardReason = blockedByGuard(action, prompt);
  if (guardReason) {
    return { kind: 'reject', reason: guardReason };
  }

  if (action === 'routine.list') {
    return { kind: 'execute' };
  }

  if (action === 'create_bot') {
    if (explicitBotCreation(prompt)) {
      return { kind: 'execute' };
    }
    return { kind: 'propose' };
  }

  if (action.startsWith('routine.')) {
    const subAction = action.slice(8) as RoutineAction;
    if (routineIntent(prompt) === subAction) {
      return { kind: 'execute' };
    }
    return { kind: 'propose' };
  }

  if (action === 'delegate') {
    if (delegationIntent(prompt)) {
      return { kind: 'execute' };
    }
    return { kind: 'propose' };
  }

  return { kind: 'propose' };
}
