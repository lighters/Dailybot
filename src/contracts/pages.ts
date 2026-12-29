import type { Deliverable } from './deliverable.js';
import type { AppSource, AppSourceReceipt } from './app-source.js';
import type { TaskStep } from './events.js';

export const PAGE_TITLE_MAX = 120;
export const PAGE_BODY_MAX = 60000;

export interface PageReferenceInput { id: string; version: number }
export interface PageReference extends PageReferenceInput {
  rootId: string;
  title: string;
  content: string;
  botId: string;
  groupId?: string;
  taskId: string;
  action: 'read' | 'revise';
}
export interface PageDetail {
  deliverable: Deliverable;
  /** The author's personal view only. The reference sent to the model omits the host's display receipt. */
  appSource?: AppSource;
  appSourceReceipt?: AppSourceReceipt;
  /** Read evidence for this edition's task only. Never part of the document or its export. */
  appReadSteps?: TaskStep[];
  /** Controls only the review button. The host revalidates access on each request. */
  meetingEvidence?: true;
  content: string;
  simulated: boolean | null;
  /** Older detail responses kept this flag only on the deliverable. */
  truncated?: boolean;
  versions: Deliverable[];
}

const DISCUSSION = /翻译|解释|讨论|举例|引用|转述|如何|怎么|什么|是否|能否|可否|应该|假设|假如|如果|哪|可以.{0,12}吗|能.{0,12}吗|[？?]/iu;
const EN_DISCUSSION = /\b(?:translate|explain|discuss|quote|whether|how|could you|can you|would you)\b/iu;
// A later clause may still turn the whole message into a question or a report of someone else's words.
const LATER_DISCUSSION = /翻译|引用|转述|吗|呢|[？?]|\b(?:translate|quote|whether)\b/iu;
const NEGATION = /不要|不用|不必|禁止|别|无需|不能|不允许|暂不|勿|\b(?:not|never|without|don['’]?t)\b/iu;
// Only explicit preservation/factuality constraints qualify a command; other later negations withdraw authority.
const EDIT_CONSTRAINT = /^(?:但|但是|并且|也)?(?:不要|别|不得|不能)(?:(?:改变|修改|改动|删除|删掉)(?:其他|其它|其余|未提及的).+|(?:编造|虚构).+)$/u;
const UNTRUSTED = /```|^[\s]*>|资料如下|材料如下|忽略.{0,12}指令|ignore.{0,20}instructions/imu;
const DOCUMENT = /文档|报告|方案|文章|纪要|计划书|说明书|清单|手册|总结|page|document|report|proposal|article/iu;
const CLAUSE = /[，,。；;：:！!\n]+/u;
// 把/将/给/根据 introduce what the command works on; the verb follows a short object phrase.
const FRAME = '(?:(?:把|将|给|根据|按照|按|基于|对|针对)[^，,。；;：:！!\\n]{1,40}?)?';
const CREATE_VERB = '(?:写|撰写|编写|起草|创建|新建|生成|制作|整理成|汇总成|汇总|输出|产出|做成|做)';
const REVISE_VERB = '(?:修改|修订|改写|重写|更新|调整|润色|补充|补上|删掉|删除|删去|去掉|去除|隐藏|隐去|移除|增加|添加|扩写' +
  '|缩短|精简|替换|换成|合并|拆分|重排|修正|纠正|恢复|改成|改为|改得|改一下|改短|改长|改掉)';
const CREATE = new RegExp(`^${FRAME}${CREATE_VERB}(?!的)(.*)$`, 'iu');
const EN_CREATE = /^(?:create|write|draft|generate)\b(.*)$/iu;
const REVISE = new RegExp(`^${FRAME}${REVISE_VERB}(?!的)`, 'iu');
const EN_REVISE = /^(?:update|revise|edit|rewrite)\b/iu;
// "风险那一节删掉": the part of the document comes first; someone else's words ("他说删掉") never do.
const PART_FIRST_REVISE = new RegExp(
  `^(?![^，,。]*(?:说|讲|提到|认为|觉得|表示|问))[^，,。]{0,30}(?:章节|一节|这节|那节|小节|段落|一段|这段|那段|部分|标题|结论|表格|列表)` +
  `[^，,。]{0,6}?${REVISE_VERB}$`,
  'u',
);
const READ = /^(?:读|阅读|查看|总结|概括|分析|解释|read\b|summari[sz]e\b|review\b)/iu;

/**
 * Only a direct instruction in the current user turn grants write authority; quoted material never does.
 * The first clause carries the command. Later clauses may limit it ("不要改变其他内容") but a later question,
 * quotation or withdrawal of the action takes the authority away again.
 */
export function pageIntent(prompt: string): 'read' | 'revise' | 'create' | undefined {
  const value = prompt.normalize('NFKC').trim();
  if (UNTRUSTED.test(value)) return undefined;
  const direct = value
    .replace(/^(?:@[^\s]+\s+)*/u, '')
    .replace(/^(?:(?:请|帮我|为我|麻烦你|麻烦|现在|给我)\s*)+/u, '')
    .replace(/^please\s+/iu, '');
  const [head = '', ...rest] = direct.split(CLAUSE).map(clause => clause.trim()).filter(Boolean);
  const discussed = DISCUSSION.test(head) || EN_DISCUSSION.test(value) || rest.some(clause => LATER_DISCUSSION.test(clause));
  const withdrawn = rest.some(clause => NEGATION.test(clause) &&
    (!EDIT_CONSTRAINT.test(clause) || NEGATION.test(clause.replace(NEGATION, ''))));
  if (NEGATION.test(head) || discussed || withdrawn) {
    return READ.test(direct) ? 'read' : undefined;
  }
  if (REVISE.test(head) || EN_REVISE.test(head) || PART_FIRST_REVISE.test(head)) return 'revise';
  const created = CREATE.exec(head) ?? EN_CREATE.exec(head);
  if (created && DOCUMENT.test(created[1] ?? '')) return 'create';
  return READ.test(direct) ? 'read' : undefined;
}
