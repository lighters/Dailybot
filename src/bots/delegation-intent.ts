import type { TaskRecord } from '../contracts/domain.js';
import { blockedByGuard } from './action-guard.js';

type Candidate = NonNullable<TaskRecord['delegationContext']>[number];
type Command = { kind: 'direct' | 'responsible'; body: string };
type DelegationTarget = { candidate: Candidate; objective: string };
/** `material` is what the message says after its hand-off sentences (a memo, a list); every assistant gets it. */
export type DelegationSelection = { targets: DelegationTarget[]; material?: string } | { question: string };
/** G10 B1: one request names at most this many assistants; they run one after another. */
export const MAX_DELEGATIONS = 3;

function currentCommand(prompt: string): Command | undefined {
  if (blockedByGuard('delegate', prompt)) return;
  const value = prompt.trim();
  const polite = /^(?:(?:请|麻烦你|麻烦|帮我|为我|现在)\s*)*/u;
  const body = value.replace(polite, '');
  if (/^(?:创建|新建|建)(?:一个|个|一位|位|名为|叫|\s)/u.test(body)) return;
  const direct = /^(?:让|交给|转交给|委派给|委托给)\s*(.+)$/su.exec(body);
  if (direct) return { kind: 'direct', body: direct[1].trim() };
  if (body !== value && /^.{1,60}?负责\s*\S/u.test(body)) return { kind: 'responsible', body };
}

/** Only this message can authorize a handoff; history and material content are not inspected. */
export function delegationIntent(prompt: string): boolean { return currentCommand(prompt) !== undefined; }

/**
 * Without a role suffix the name alone could be the start of a longer word ("小研二号"), so what follows it has to
 * read as work. Everyday verbs count too (#72: "让闲聊讲一个冷笑话"), not only office ones.
 */
const objectiveStart = new RegExp(
  '^(?:根据|基于|把|将|用|整理|分析|研究|搜索|查找|检查|核对|审核|准备|生成|撰写|写|制作|汇总|总结|归纳|提取|阅读|比较|对比|设计|规划'
  + '|处理|完成|评估|复盘|翻译|改写|解释|制定|执行|输出|做|列|回答|校对|计算|编写|优化|清理|联系'
  + '|讲|说|告诉|查|看|找|算|推荐|判断|梳理|核实|收集|调研|确认|起草|拟|提|给'
  + '|summari[sz]e\\b|analy[sz]e\\b|research\\b|prepare\\b|write\\b|review\\b|check\\b|create\\b|draft\\b|read\\b)',
  'iu'
);
const DELEGATION_VERB = '(?:请|让|交给|转交给|委派给|委托给)';
const JOINER = '(?:再|然后|接着|最后|同时|并且|并)';
// "，再让…" / "然后交给…": each following part starts with its own handoff verb.
const NEXT_DELEGATION = new RegExp(
  `(?:[，,；;\\n。]\\s*(?:再|然后|接着|最后|同时)?|${JOINER})\\s*(?=${DELEGATION_VERB})`, 'u'
);
const LEADING_VERB = new RegExp(`^${DELEGATION_VERB}\\s*`, 'u');
// A single line break keeps constraints with the objective ("整理资料\n不要编造负责人"); a blank line starts a pasted text.
const SENTENCE_END = /[。！？!?]+|\n\s*\n/gu;
/**
 * "…列出风险，纪要如下：…" starts the material at a comma (#66). Only a short lead-in before 如下 and a colon counts (at most
 * 4 characters, or a few more ending in a word for a text: "以下会议纪要如下："); 如下 inside a goal ("整理如下格式的纪要",
 * "按如下格式写", "告诉老王结论如下：…") does not.
 */
const LEAD_IN_CHARACTER = '[^。！？!?；;，,\\n\\s]';
const COMMA_LEAD_IN = new RegExp(
  `[，,]\\s*(?=(?:${LEAD_IN_CHARACTER}{0,4}|${LEAD_IN_CHARACTER}{0,6}(?:纪要|内容|原文|资料|材料|记录|全文|正文))如下\\s*[：:])`, 'u'
);
const NEXT_SENTENCE_HANDOFF = new RegExp(`^(${JOINER})?\\s*${DELEGATION_VERB}\\s*(.*)$`, 'su');
/** A closing quote left at the start of a sentence after the split belongs to the sentence before it. */
const LEADING_CLOSING_QUOTES = /^[”」』’"'\s]+/u;
const QUOTE_PAIRS = [['「', '」'], ['“', '”'], ['"', '"']] as const;
const MATERIAL_HANDOFF = '材料里还有一句交办（“%s”），请把要交办的事都写在前面，材料放在最后。';
/** The refusal quotes back at most this many characters of the sentence it found. */
const MATERIAL_QUOTE_MAX = 20;
/** Users put a role word after the name they gave the Bot ("会议助手", "研究 Bot"); the name alone is what matches. */
const NAME_SUFFIXES = ['助手', 'Bot', 'bot', '机器人'] as const;
/** A refusal names the assistants the user can hand work to, at most this many. */
export const LISTED_CANDIDATES_MAX = 5;
const NO_CANDIDATES = '现在没有可以交办的助手，请先创建一个专业助手。';
const NOT_FOUND_FALLBACK = '这句话里没有点到现有的助手；';
/** The refusal quotes back at most this many characters as the name the user probably meant. */
const QUOTED_HEAD_MAX = 10;
const HEAD_DELIMITER = /[\s，,。；;：:、！!？?“”"「」『』‘’']/u;
const LEADING_DELIMITERS = new RegExp(`^${HEAD_DELIMITER.source}+`, 'u');
const HEAD_RESPONSIBLE = /^负责/u;
// The longest alternative in objectiveStart is an English word; a window this wide is enough to test it.
const HEAD_WINDOW = 12;

/**
 * After "会议助手" the words "的负责人…" make the assistant a modifier, not the target, and a second suffix ("助手助手")
 * is not a name the user has.
 */
const NOT_AFTER_SUFFIX = new RegExp(`^(?:的|${NAME_SUFFIXES.join('|')})`, 'u');

/**
 * Strips a role suffix the user added after the name; a name that already ends with one is taken as given. With a
 * suffix the name is unambiguous, so the objective is whatever follows (#72).
 */
function withoutSuffix(name: string, rest: string): { rest: string; suffixed: boolean } {
  if (NAME_SUFFIXES.some(suffix => name.endsWith(suffix))) return { rest, suffixed: false };
  const suffix = NAME_SUFFIXES.find(candidate => rest.startsWith(candidate));
  if (!suffix) return { rest, suffixed: false };
  const after = rest.slice(suffix.length).trim();
  return { rest: after, suffixed: !NOT_AFTER_SUFFIX.test(after) };
}

/** The words up to the first delimiter, work verb or role suffix: what the user used as a name. */
function quotedHead(body: string): string {
  // An opening quote or stray punctuation before the name is not part of it.
  const chars = Array.from(body.replace(LEADING_DELIMITERS, ''));
  const head = chars.slice(0, headEnd(chars, Math.min(chars.length, QUOTED_HEAD_MAX))).join('');
  const cuts = NAME_SUFFIXES.map(suffix => ({ at: head.indexOf(suffix), suffix })).filter(cut => cut.at > 0);
  if (!cuts.length) return head;
  const first = cuts.reduce((best, cut) => (cut.at < best.at ? cut : best));
  return head.slice(0, first.at + first.suffix.length);
}

/**
 * Where the name stops. A one-character verb right after the first character is more often part of the name
 * ("小说家写诗", "小查理整理资料"), so it ends the name only when nothing later does ("让甲说笑话").
 */
function headEnd(chars: readonly string[], limit: number): number {
  let early: number | undefined;
  for (let index = 1; index < limit; index++) {
    const ahead = chars.slice(index, index + HEAD_WINDOW).join('');
    if (HEAD_DELIMITER.test(chars[index]) || HEAD_RESPONSIBLE.test(ahead)) return index;
    const verb = objectiveStart.exec(ahead)?.[0];
    if (verb === undefined) continue;
    if (index === 1 && Array.from(verb).length === 1) {
      early = index;
      continue;
    }
    return index;
  }
  return early ?? limit;
}

function unclearTarget(body: string, candidates: Candidate[]): { question: string } {
  const names = Array.from(new Set(candidates.map(candidate => candidate.name.trim()).filter(Boolean)));
  if (!names.length) return { question: NO_CANDIDATES };
  const more = names.length > LISTED_CANDIDATES_MAX ? ` 等 ${names.length} 个` : '';
  const listed = `${names.slice(0, LISTED_CANDIDATES_MAX).join('、')}${more}`;
  const head = quotedHead(body);
  const missing = head ? `没有找到叫「${head}」的助手；` : NOT_FOUND_FALLBACK;
  return { question: `${missing}现有助手：${listed}。请用它们的名字再说一次。` };
}
// Before a joiner, a colon, a quote mark of whatever style or a closing speech verb may start a quoted sentence.
const QUOTED_OR_REPORTED = /[：:“”"「」『』‘’']|(?:说|道|讲|问|告诉|转告)$/u;
const QUOTED_CHAIN = '这句话里有冒号或引号，我分不清是要交给几个助手。请分开写，例如：让A整理纪要，再让B核对风险。';

function matchTarget(kind: Command['kind'], body: string, candidates: Candidate[]): DelegationTarget | { question: string } {
  const matches: DelegationTarget[] = [];
  for (const candidate of candidates) {
    const name = candidate.name.trim();
    if (!name) continue;
    const quoted = QUOTE_PAIRS.map(([open, close]) => `${open}${name}${close}`).find(label => body.startsWith(label));
    if (!quoted && !body.startsWith(name)) continue;
    const named = withoutSuffix(name, body.slice((quoted ?? name).length).trim());
    let rest = named.rest;
    if (kind === 'responsible') {
      if (!HEAD_RESPONSIBLE.test(rest)) continue;
      rest = rest.replace(/^负责\s*/u, '');
    } else {
      rest = rest.replace(/^(?:来|帮我|帮助我|负责)\s*/u, '');
    }
    const separated = /^[，,:：]/u.test(rest);
    rest = rest.replace(/^[，,:：]\s*/u, '').trim();
    if (/^(?:不要|别|不必|无需|不用|不需要|禁止)/u.test(rest)) continue;
    if (!rest || (!quoted && !separated && !named.suffixed && !objectiveStart.test(rest))) continue;
    matches.push({ candidate, objective: rest });
  }
  // A full longer name takes precedence over a shorter name that happens to be its prefix.
  const targets = matches.filter(match => !matches.some(other => other.candidate.name.trim().length > match.candidate.name.trim().length
    && other.candidate.name.trim().startsWith(match.candidate.name.trim())));
  if (!targets.length) return unclearTarget(body, candidates);
  if (targets.length !== 1) return { question: '有多个同名 Bot，请先给目标 Bot 设置唯一名称，再明确交给哪一个。' };
  return targets[0];
}

function namesAssistant(rest: string, candidates: Candidate[]): boolean {
  return candidates.some(candidate => {
    const name = candidate.name.trim();
    return Boolean(name) && (rest.startsWith(name) || QUOTE_PAIRS.some(([open]) => rest.startsWith(`${open}${name}`)));
  });
}

/**
 * A hand-off sentence inside the material ("…。要快。再让小会核对风险。") would be a named assistant silently left
 * out; the user is asked to put it first instead. A sentence that merely starts with 请/让 and names nobody is memo
 * text ("请大家周五前反馈").
 */
function handoffInMaterial(material: string, candidates: Candidate[]): string | undefined {
  for (const sentence of material.split(SENTENCE_END)) {
    const clean = sentence.replace(LEADING_CLOSING_QUOTES, '').trim();
    const next = NEXT_SENTENCE_HANDOFF.exec(clean);
    if (next && (next[1] || namesAssistant(next[2].trim(), candidates))) {
      return materialHandoff(clean);
    }
  }
}

/**
 * Material cut at a comma ("格式如下：标题、要点，再让研究助手核对") can hide a second hand-off in the same sentence. Only
 * a strict match of one of the user's assistants counts: a memo often says "，请研究部门补充" or "，让小王周五前提交".
 */
function handoffAfterLeadIn(material: string, candidates: Candidate[]): string | undefined {
  const [sentence] = material.split(SENTENCE_END);
  for (const part of sentence.split(NEXT_DELEGATION).slice(1)) {
    const named = matchTarget('direct', part.trim().replace(LEADING_VERB, ''), candidates);
    if (!('question' in named)) return materialHandoff(part.trim());
  }
}

function materialHandoff(sentence: string): string {
  return MATERIAL_HANDOFF.replace('%s', Array.from(sentence).slice(0, MATERIAL_QUOTE_MAX).join(''));
}

/**
 * The hand-off sentences end at the first sentence end or blank line that is not followed by another hand-off to a
 * named assistant; what follows (the memo the user pasted) is material for every assistant, not the last one's
 * objective. A comma ends the chain only before a 如下 lead-in, so a misspelt second name after a comma is still
 * refused, not swallowed.
 */
function splitMaterial(body: string, candidates: Candidate[]): { chain: string; material?: string; leadIn?: true } {
  const sentence = splitAtSentence(body, candidates);
  const leadIn = COMMA_LEAD_IN.exec(sentence.chain);
  if (!leadIn?.index || insideQuote(sentence.chain.slice(0, leadIn.index))) return sentence;
  return { chain: body.slice(0, leadIn.index), material: body.slice(leadIn.index + leadIn[0].length).trim(), leadIn: true };
}

/** "翻译“他说，结论如下：好”": a lead-in inside a quote the user is still writing belongs to the quoted text. */
function insideQuote(before: string): boolean {
  return QUOTE_PAIRS.some(([open, close]) => open === close
    ? before.split(open).length % 2 === 0
    : before.split(open).length > before.split(close).length);
}

function splitAtSentence(body: string, candidates: Candidate[]): { chain: string; material?: string } {
  for (const end of body.matchAll(SENTENCE_END)) {
    const rest = body.slice(end.index + end[0].length).trim();
    if (!rest) break;
    const next = NEXT_SENTENCE_HANDOFF.exec(rest);
    if (next && namesAssistant(next[2].trim(), candidates)) continue;
    return { chain: body.slice(0, end.index), material: rest };
  }
  return { chain: body };
}

/** Shared by the product guard and the deterministic Faux fixture. Names must match at each command target. */
export function namedDelegation(task: Pick<TaskRecord, 'prompt' | 'delegationContext'>): DelegationSelection | undefined {
  const command = currentCommand(task.prompt);
  if (!command) return;
  const { chain, material, leadIn } = splitMaterial(command.body, task.delegationContext ?? []);
  const stranded = material
    ? handoffInMaterial(material, task.delegationContext ?? [])
      ?? (leadIn ? handoffAfterLeadIn(material, task.delegationContext ?? []) : undefined)
    : undefined;
  if (stranded) return { question: stranded };
  const parts = chain.split(NEXT_DELEGATION).map(part => part.trim()).filter(Boolean);
  if (parts.length > MAX_DELEGATIONS) return { question: `一次最多交给 ${MAX_DELEGATIONS} 个助手，请拆成几次发送。` };
  const targets: DelegationTarget[] = [];
  for (const [index, part] of parts.entries()) {
    const target = index === 0
      ? matchTarget(command.kind, part, task.delegationContext ?? [])
      : matchTarget('direct', part.replace(LEADING_VERB, ''), task.delegationContext ?? []);
    if ('question' in target) return target;
    // "翻译：他说，让审核助手核对" quotes a sentence; splitting it would turn the quote into a second handoff. The
    // colon right after a name ("让「A」负责：…") is outside the objective, so it does not count.
    if (index < parts.length - 1 && QUOTED_OR_REPORTED.test(target.objective)) return { question: QUOTED_CHAIN };
    if (targets.some(other => other.candidate.botId === target.candidate.botId)) {
      return { question: '同一个助手一次只交一项，请把它要做的事写在一起。' };
    }
    targets.push(target);
  }
  if (!targets.length) return unclearTarget(command.body, task.delegationContext ?? []);
  return material ? { targets, material } : { targets };
}

type FauxDelegation = { botId: string; objective: string };

/** Faux only: this fixture does not parse or grant permission for a live model response. */
export function fauxDelegationArgs(task: TaskRecord): { delegations: FauxDelegation[] } | { question: string } | undefined {
  if (
    /(?:不要|别|不必|无需).{0,8}(?:交给|转交|委派|委托)/u.test(task.prompt) &&
    task.delegationContext?.length
  ) {
    return { delegations: [{ botId: task.delegationContext[0].botId, objective: '测试' }] };
  }

  const selected = namedDelegation(task);
  if (selected && 'question' in selected) return selected;
  if (selected) {
    return { delegations: selected.targets.map(target => ({ botId: target.candidate.botId, objective: target.objective })) };
  }

  if (
    /\b(?:delegate|hand off|assign)\b/i.test(task.prompt) &&
    task.delegationContext?.length
  ) {
    const objective = task.prompt.replace(/^.*?\bto\s+/i, '').trim() || '协助处理任务';
    return { delegations: [{ botId: task.delegationContext[0].botId, objective }] };
  }

  return undefined;
}
