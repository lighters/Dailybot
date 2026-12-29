import type { RoutineAction } from '../routines/intent.js';
import { routineIntent } from '../routines/intent.js';
import { currentRequestOnly } from '../contracts/memory.js';
import { explicitBotCreation } from './creation-intent.js';
import { delegationIntent } from './delegation-intent.js';
import { ZH_NEGATION_WORDS } from './negation.js';

export type GuardedAction =
  | 'create_bot'
  | 'create_goal'
  | 'routine.create'
  | 'routine.update'
  | 'routine.pause'
  | 'routine.resume'
  | 'routine.delete'
  | 'routine.list'
  | 'delegate'
  | 'connector.write';

export type GuardDecision =
  | { kind: 'execute' }
  | { kind: 'propose' }
  | { kind: 'reject'; reason: string };

const EN_NEGATION_PREFIX = String.raw`\b(?:don'?t|do not|never|no need to|without)\b.{0,20}\b`;
// 别 inside 分别/特别/区别 is not a negation, and a negation never reaches past its own clause.
const ZH_NEGATION_PREFIX = `${ZH_NEGATION_WORDS}[^。，,；;！!？?\\n]{0,8}`;
export const ONGOING_GOAL_WORDS = /持续|跟进|跟踪|直到|一直|长期|定期|每天|每周|每月|推进/u;

// A negation only stops the action it names: "创建这个，不要修改其他计划" must still create.
const ACTION_VERBS: Record<Exclude<GuardedAction, 'routine.list'>, { zh: string; en: string }> = {
  create_bot: { zh: '创建|新建|建立|添加|设置', en: 'create|make|set up' },
  create_goal: {
    zh: `(?:创建|新建|建立)\\s*(?:一个|任何|新的|这个)?\\s*目标|${ONGOING_GOAL_WORDS.source}`,
    en: 'create|track|follow|monitor|continue',
  },
  'routine.create': { zh: '创建|新建|建立|设置|设定|安排|添加', en: 'create|schedule|set up|remind|make' },
  'routine.update': { zh: '修改|更改|改动|调整|改成|改为|编辑', en: 'change|edit|update|modify' },
  'routine.pause': { zh: '暂停|停止|停用', en: 'pause|stop' },
  'routine.resume': { zh: '恢复|启动|重新开启', en: 'resume|restart' },
  'routine.delete': { zh: '删除|移除|取消', en: 'delete|remove|cancel' },
  delegate: { zh: '让|交给|转交|委派|委托|交办', en: 'delegate|hand|assign' },
  'connector.write': { zh: '创建|新建|建|提交|发表|发|评论|回复|开', en: 'create|open|file|comment|post|reply' },
};
// Negations that stop any action, whatever verb follows.
const ZH_ANY_ACTION_NEGATION = new RegExp(`${ZH_NEGATION_PREFIX}(?:真的|实际|执行|操作|动手)`, 'u');

function negatesAction(action: Exclude<GuardedAction, 'routine.list'>, value: string): boolean {
  const verbs = ACTION_VERBS[action];
  return new RegExp(`${ZH_NEGATION_PREFIX}(?:${verbs.zh})`, 'u').test(value)
    || new RegExp(`${EN_NEGATION_PREFIX}(?:${verbs.en})\\b`, 'iu').test(value)
    || ZH_ANY_ACTION_NEGATION.test(value);
}
const EN_INQUIRY =
  /^(?:how|why|what|explain|translate|summari[sz]e|can you explain)\b/iu;
const ZH_ADVICE_ONLY =
  /(?:仅|只|先|只是|仅是).{0,8}(?:方案|建议|解释|说明|草稿|示例|举例|例子|引用|假设)/u;
const ZH_DIRECTIVE_PREFIX =
  /^(?:(?:请|帮我|麻烦你|给我)\s*)+/u;
const ZH_DISCUSS =
  /^(?:翻译|润色|解释|总结|概括|转述|分析|举例|如何|怎么设置|讨论|为什么|为何)/u;
const ZH_STRONG_DELEGATION =
  /^(?:(?:请|麻烦你|麻烦|帮我|为我|现在)\s*)*(?:让|交给|转交给|委派给|委托给)\s*(?:「[^」]+」|“[^”]+”|"[^"]+")\s*(?:负责\s*)?[:：]/u;

// Models re-type curly quotes as straight ones when they quote the user; NFKC keeps them distinct.
function normalizeQuoted(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[“”„‟″]/gu, '"')
    .replace(/[‘’‚‛′]/gu, "'")
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase();
}

/** Shared by every tool schema's `instruction`: the words quoted from this turn's user message. */
export const INSTRUCTION_LIMITS = { minLength: 2, maxLength: 500 } as const;

export function instructionBound(prompt: string, instruction: string): boolean {
  const normPrompt = normalizeQuoted(prompt);
  const normInst = normalizeQuoted(instruction);
  if (normInst.length < 2) {
    return false;
  }
  return normPrompt.includes(normInst);
}

/**
 * Simulation only: the Faux tools quote the user's message as their instruction, and a message longer than the tool's
 * limit would fail its schema and drop the action (#67). The cut keeps the start; if normalising the cut text no
 * longer matches the message (a split combining mark), it steps back one character at a time.
 */
export function clippedInstruction(prompt: string, instruction: string): string {
  const characters = Array.from(instruction);
  if (characters.length <= INSTRUCTION_LIMITS.maxLength) return instruction;
  for (let end = INSTRUCTION_LIMITS.maxLength; end > INSTRUCTION_LIMITS.minLength; end--) {
    const clip = characters.slice(0, end).join('');
    if (instructionBound(prompt, clip)) return clip;
  }
  return characters.slice(0, INSTRUCTION_LIMITS.maxLength).join('');
}

// A run this short ("天气") is too easy to share by chance to prove the card repeats the user.
const MIN_SHARED_WORDS = 4;

function longestSharedRun(a: string, b: string): number {
  let best = 0;
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      current[j] = previous[j - 1] + 1;
      best = Math.max(best, current[j]);
    }
    previous = current;
  }
  return best;
}

/**
 * True when proposed content repeats the user's quoted words: it contains the whole quote, or at least half
 * of it is one run copied from the quote. Content rewritten from injected text shares at most a fragment.
 */
export function repeatsQuote(content: string, quote: string): boolean {
  if (instructionBound(content, quote)) return true;
  const value = normalizeQuoted(content);
  const shared = longestSharedRun(value, normalizeQuoted(quote));
  return shared >= MIN_SHARED_WORDS && shared * 2 >= value.length;
}

export function blockedByGuard(action: GuardedAction, prompt: string): string | undefined {
  const value = prompt.trim();
  const strongTarget = ZH_STRONG_DELEGATION.test(value);

  // Listing changes nothing, so "不要修改任何计划" or "只说明" never stops a read.
  if (action !== 'routine.list' && negatesAction(action, value)) {
    return '用户明确要求不执行该操作';
  }

  if (EN_INQUIRY.test(value)) {
    return '这是提问、说明或翻译请求，不执行配置';
  }

  if (action !== 'routine.list' && ZH_ADVICE_ONLY.test(value)) {
    return '用户明确要求不执行该操作';
  }

  if (action.startsWith('routine.')) {
    if (action === 'routine.update' && currentRequestOnly(value)) {
      return '这次是临时调整，原计划保持不变。';
    }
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
    if (action === 'routine.update' && /以后都|今后都|从今(?:以后|往后)|从现在起|往后都/u.test(prompt)) {
      return { kind: 'propose' };
    }
    if (routineIntent(prompt) === subAction) {
      return { kind: 'execute' };
    }
    return { kind: 'propose' };
  }

  // Anything sent to an outside service is shown on a card first, however explicit the request.
  if (action === 'connector.write') {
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
