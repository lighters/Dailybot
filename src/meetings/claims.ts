import type { MeetingClaim, MeetingRow } from '../contracts/meeting-evidence.js';
import { withoutFencedCode } from '../contracts/markdown-lines.js';

const MAX_CLAIMS = 20;
const MAX_QUOTES = 4;
const MAX_SENTENCE = 220;
type SourceText = { content: string; partial?: boolean };

function value(text = '') {
  const clean = text.trim().replace(/[。.]$/u, '');
  return !clean || /^(?:待核|待定|待确认|未知|未提供|未明确|不详|无|[-—])$/u.test(clean) ? undefined : clean;
}

// Parse the delivered text only. A model-supplied link, reference, quote or line number cannot grant a read.
function claims(body: string) {
  const result: MeetingClaim[] = [];
  let table = false;
  for (const line of withoutFencedCode(body).split(/\r?\n/u)) {
    const clean = line.trim().replace(/\*\*/gu, '').replace(/^(?:[-+*]|\d+[.、)])\s*/u, '');
    if (clean.startsWith('>')) continue;
    if (result.length > MAX_CLAIMS) break;
    if (/^(?:决定|进展)[：:]/u.test(clean)) {
      const text = value(clean.slice(3));
      if (text) result.push({ kind: clean.startsWith('决定') ? 'decision' : 'progress', text });
      continue;
    }
    if (!clean.includes('|')) table = false;
    const fields = clean.replace(/^\||\|$/gu, '').split(/[|｜;；]/u).map(part => part.trim());
    const [first, second, third] = fields;
    if (/^行动项?$/u.test(first) && /^(?:负责人|责任人|交付人)$/u.test(second) && /^(?:期限|截止日?)$/u.test(third)) {
      table = true;
      continue;
    }
    if (/^行动项?[：:]/u.test(first)) {
      const text = value(first.replace(/^行动项?[：:]/u, ''));
      const field = (label: RegExp) => {
        const matching = fields.filter(part => label.test(part));
        return matching.length === 1 ? value(matching[0].replace(label, '')) : undefined;
      };
      const owner = field(/^(?:负责人|责任人|交付人)[：:]/u);
      const due = field(/^(?:期限|截止日?|截止时间)[：:]/u);
      if (text) result.push({ kind: 'action', text, owner, due });
    } else if (table && fields.length === 3 && first && !/^:?-+:?$/u.test(first)) {
      result.push({ kind: 'action', text: first, owner: value(second), due: value(third) });
    }
  }
  return result;
}

const unsure = /[?？]|不|未|取消|作废|暂停|待[定核]|待确认|拟|建议|考虑|可能|或由|如果|是否|暂缓|暂定|拒绝|否决|假设|讨论|再议|撤销|示例/u;
const sensitive = /https?:\/\/|(?:token|scode|password|secret|密钥|密码)\s*[：:=]|bearer\s+/iu;
const generic = /^(?:负责人|截止日?|期限|日期|决定|行动项?|任务|交付人)$/u;
const owner = /(?:负责[人者]|责任人|交付人)\s*[为是：:]\s*([\p{L}\d._-]{1,30})|(?:改)?由\s*([\p{L}\d._-]{1,30}?)(?=负责|在|于|提交|完成)/gu;
const date = /(?:[上下本]?周|星期)[一二三四五六日天]|\d{4}-\d{2}-\d{2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]/gu;

// A shared full stop is insufficient. After removing *one* named action, person and date, only
// linking words may remain. A second subject, example or unrecognized syntax stays pending.
const syntax = /本周|本期|本次|上周|上期|上次|会议|决定|行动项?|仍|改由|负责|顺延至?|延至|延期至|提前至|改为|交付|在|于|前|完成|提交|截止(?:时间|日期|日)?|期限|最晚|为|是|到|至|[，,。；;：:|｜\s]/gu;

function fieldsOf(original: string, claim: MeetingClaim) {
  const sentence = original.replace(/^(?:[-+*]|\d+[.、)])\s+/u, '');
  if (unsure.test(sentence)) return;
  if (claim.kind === 'progress') {
    const progress = value(sentence.replace(/^(?:本周|本次)?进展[：:]\s*/u, ''));
    return progress === claim.text && /已(?:经)?(?:完成|提交|上线|通过|交付|修复|发布|合并|调整|解决)/u.test(progress) ? {} : undefined;
  }
  if (claim.kind === 'decision') {
    const decision = /^(?:本次|本周|本期|会议)?决定[：:]\s*(.+)$/u.exec(sentence);
    return decision && value(decision[1]) === claim.text ? {} : undefined;
  }
  const people = [...sentence.matchAll(owner)];
  const dates = [...sentence.matchAll(date)];
  if (people.length > 1 || dates.length > 1) return;
  // In a list "检查编译结果 小周" confirms the literal action, not the person's role or a deadline.
  if (original !== sentence && !people.length && !dates.length && sentence.startsWith(claim.text + ' ')) {
    const suffix = sentence.slice(claim.text.length).trim();
    if (/^\p{Script=Han}{2,4}$/u.test(suffix) && !/[与及和等]|负责|完成|延迟|延期|变更|取消|暂停|失败|推迟/u.test(suffix)) return {};
  }
  const action = sentence.replace(owner, '').replace(date, '');
  if (!action.includes(claim.text) || action.replace(claim.text, '').replace(syntax, '')) return;
  const when = dates[0];
  const deadline = when && (/(?:截止(?:时间|日期|日)?|期限|顺延至|延至|改为|最晚)\s*[为是：:到至]?\s*$/u.test(sentence.slice(0, when.index))
    || /^前/u.test(sentence.slice(when.index + when[0].length)));
  return { owner: people[0]?.[1] ?? people[0]?.[2], due: deadline ? when[0] : undefined };
}

function review(claim: MeetingClaim, sources: SourceText[]): MeetingRow {
  const quotes: MeetingRow['quotes'] = [];
  const seen = new Set<string>();
  const owners = new Set<string | undefined>();
  const dates = new Set<string | undefined>();
  if (Array.from(claim.text).length < 2 || generic.test(claim.text)) {
    return { claim, match: { text: false, owner: false, due: false }, quotes };
  }
  let safe = !sources.some(source => source.partial);
  let omitted = false;
  for (const [source, { content }] of sources.entries()) {
    for (const hit of content.matchAll(/[^\n\r。？！!?]+[。？！!?]?/gu)) {
      const text = hit[0].trim();
      if (!text.includes(claim.text)) continue;
      if (text.length > MAX_SENTENCE || sensitive.test(text)) {
        omitted = true;
        safe = false;
        continue;
      }
      const key = source + ':' + text;
      if (seen.has(key)) continue;
      seen.add(key);
      const fields = fieldsOf(text, claim);
      if (!fields) safe = false;
      owners.add(fields?.owner);
      dates.add(fields?.due);
      if (quotes.length >= MAX_QUOTES) omitted = true;
      else {
        const offset = hit.index + hit[0].indexOf(text);
        const line = content.slice(0, offset).split(/\r\n?|\n/u).length;
        quotes.push({ source, offset, line, text });
      }
    }
  }
  const text = safe && quotes.length > 0 && !omitted;
  const match = {
    text,
    owner: text && !!claim.owner && owners.size === 1 && owners.has(claim.owner),
    due: text && !!claim.due && dates.size === 1 && dates.has(claim.due),
  };
  const conflict = owners.size > 1 || dates.size > 1;
  return { claim, match, quotes, ...(conflict ? { conflict: true } : {}), ...(omitted ? { omitted: true } : {}) };
}

export function checkMeetingClaims(body: string, sources: SourceText[]) {
  const items = claims(body);
  const literal = sources.map(source => ({ ...source, content: withoutFencedCode(source.content) }));
  return { rows: items.slice(0, MAX_CLAIMS).map(item => review(item, literal)),
    ...(items.length > MAX_CLAIMS ? { omitted: true as const } : {}) };
}
