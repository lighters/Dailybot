import type { TaskRecord } from '../contracts/domain.js';
import { blockedByGuard } from './action-guard.js';

type Candidate = NonNullable<TaskRecord['delegationContext']>[number];
type Command = { kind: 'direct' | 'responsible'; body: string };
export type DelegationTarget = { candidate: Candidate; objective: string };
export type DelegationSelection = { targets: DelegationTarget[] } | { question: string };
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

const objectiveStart = /^(?:根据|基于|把|将|用|整理|分析|研究|搜索|查找|检查|核对|审核|准备|生成|撰写|写|制作|汇总|总结|归纳|提取|阅读|比较|对比|设计|规划|处理|完成|评估|复盘|翻译|改写|解释|制定|执行|输出|做|列|回答|校对|计算|编写|优化|清理|联系|summari[sz]e\b|analy[sz]e\b|research\b|prepare\b|write\b|review\b|check\b|create\b|draft\b|read\b)/iu;
const DELEGATION_VERB = '(?:请|让|交给|转交给|委派给|委托给)';
// "，再让…" / "然后交给…": each following part starts with its own handoff verb.
const NEXT_DELEGATION = new RegExp(
  `(?:[，,；;\\n。]\\s*(?:再|然后|接着|最后|同时)?|(?:再|然后|接着|最后|同时|并且|并))\\s*(?=${DELEGATION_VERB})`, 'u'
);
const LEADING_VERB = new RegExp(`^${DELEGATION_VERB}\\s*`, 'u');
const UNCLEAR_TARGET = '请明确每个已有 Bot 的完整名称和要交给它的任务。';
// Before a joiner, a colon, a quote mark of whatever style or a closing speech verb may start a quoted sentence.
const QUOTED_OR_REPORTED = /[：:“”"「」『』‘’']|(?:说|道|讲|问|告诉|转告)$/u;
const QUOTED_CHAIN = '这句话里有冒号或引号，我分不清是要交给几个助手。请分开写，例如：让A整理纪要，再让B核对风险。';

function matchTarget(kind: Command['kind'], body: string, candidates: Candidate[]): DelegationTarget | { question: string } {
  const matches: DelegationTarget[] = [];
  for (const candidate of candidates) {
    const name = candidate.name.trim();
    if (!name) continue;
    const quoted = [['「', '」'], ['“', '”'], ['"', '"']].map(([open, close]) => `${open}${name}${close}`)
      .find(label => body.startsWith(label));
    if (!quoted && !body.startsWith(name)) continue;
    let rest = body.slice((quoted ?? name).length).trim();
    if (kind === 'responsible') {
      if (!/^负责/u.test(rest)) continue;
      rest = rest.replace(/^负责\s*/u, '');
    } else {
      rest = rest.replace(/^(?:来|帮我|帮助我|负责)\s*/u, '');
    }
    const separated = /^[，,:：]/u.test(rest);
    rest = rest.replace(/^[，,:：]\s*/u, '').trim();
    if (/^(?:不要|别|不必|无需|不用|不需要|禁止)/u.test(rest)) continue;
    if (!rest || (!quoted && !separated && !objectiveStart.test(rest))) continue;
    matches.push({ candidate, objective: rest });
  }
  // A full longer name takes precedence over a shorter name that happens to be its prefix.
  const targets = matches.filter(match => !matches.some(other => other.candidate.name.trim().length > match.candidate.name.trim().length
    && other.candidate.name.trim().startsWith(match.candidate.name.trim())));
  if (!targets.length) return { question: UNCLEAR_TARGET };
  if (targets.length !== 1) return { question: '有多个同名 Bot，请先给目标 Bot 设置唯一名称，再明确交给哪一个。' };
  return targets[0];
}

/** Shared by the product guard and the deterministic Faux fixture. Names must match at each command target. */
export function namedDelegation(task: Pick<TaskRecord, 'prompt' | 'delegationContext'>): DelegationSelection | undefined {
  const command = currentCommand(task.prompt);
  if (!command) return;
  const parts = command.body.split(NEXT_DELEGATION).map(part => part.trim()).filter(Boolean);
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
  return targets.length ? { targets } : { question: UNCLEAR_TARGET };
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
