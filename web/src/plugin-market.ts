import type { ConnectorCatalogEntry } from '../../src/connectors/framework/service';
import { sendOnly, wecomPageKind } from '../../src/contracts/app-source';
import type { Skill } from '../../src/contracts/skills';
import type { IconName } from './icons';
import type { SkillDraft } from './skill-import';
import type { WorkTask } from './work-setup';

type Preview = Pick<ConnectorCatalogEntry, 'id' | 'name' | 'description'>;
type AppGuide = { summary: string; aliases: string; method: string };

const guides: Record<string, AppGuide> = {
  wecom: {
    summary: '查日程、整理纪要，核对文档和表格',
    aliases: '企微 qywx 企业微信 wecom 微信工作 邮箱 邮件 待办 通讯录 联系人 会议纪要 会前准备',
    method: '手机扫码',
  },
  feishu: {
    summary: '从群消息和云文档提取决定与待办',
    aliases: '飞书 feishu lark 国际版 群聊摘要 docx 会议纪要 知识库 wiki',
    method: '自建应用',
  },
  gitee: {
    summary: '用 Issue、PR 和提交写研发周报',
    aliases: '码云 gitee 合并请求 pull request 代码仓库 开发进度',
    method: '私人令牌',
  },
  github: {
    summary: '跟进仓库里的问题、拉取请求和提交',
    aliases: 'github issue pr pull request 代码 研发周报 开发',
    method: '访问令牌',
  },
  notion: {
    summary: '查找页面和数据库，整理项目资料',
    aliases: 'notion 笔记 文档 知识库 协作',
    method: '集成密钥',
  },
  imap: {
    summary: '搜索邮件，提取需要回复的事项',
    aliases: '邮箱 email imap mail 邮件 收件箱',
    method: '邮箱授权码',
  },
  'wecom-dayuan': {
    summary: '用大渊按群名查消息，需单独配置',
    aliases: '企微群 大渊 dayuan 群聊摘要 群消息',
    method: '本机程序',
  },
};

export function appGuide(entry: Preview): AppGuide {
  return Object.hasOwn(guides, entry.id) ? guides[entry.id] : { summary: entry.description, aliases: '', method: '' };
}

export function matchesTerms(text: string, search: string): boolean {
  const all = text.normalize('NFKC').toLowerCase();
  return search.normalize('NFKC').toLowerCase().trim().split(/\s+/u).every(word => all.includes(word));
}

export function connectorMatches(entry: Preview, query: string): boolean {
  const guide = appGuide(entry);
  return matchesTerms([entry.id, entry.name, entry.description, guide.summary, guide.aliases, guide.method].join(' '), query);
}

const preferred = ['wecom', 'feishu', 'gitee'];
export function domesticFirst<T extends { id: string }>(entries: readonly T[]): T[] {
  const rank = (id: string) => preferred.includes(id) ? preferred.indexOf(id) : preferred.length;
  return [...entries].sort((a, b) => rank(a.id) - rank(b.id));
}

/** Draft text never embeds provider-controlled names, links or private IDs. The host binds the selected resource. */
export function sourcePrompt(id: string, resource: string, title?: string): string | undefined {
  if (sendOnly(id, resource)) return undefined;
  const cite = '请标明来源和时间。没有依据的地方标为待核。';
  if (id === 'gitee' || id === 'github') {
    return '请把这个仓库近 7 天的 Issue、合并请求和提交整理成研发周报。分成已交付、阻塞和下一步，附原始链接。' + cite;
  }
  if (id === 'wecom' && resource === 'account:meetings') {
    return '请整理最近一次已结束的会议，列出决定、待办、负责人和截止日期。没有会议纪要时请说明。' + cite;
  }
  if (id === 'wecom' && resource === 'account:calendar') {
    return '请根据未来 24 小时的日程，按时间列出会议、冲突和需要准备的材料。' + cite;
  }
  if (id === 'wecom' && resource === 'account:contacts') {
    return '请先问我想找哪位同事，再查询通讯录。遇到同名联系人时列出部门供我确认。';
  }
  if (id === 'imap' || (id === 'wecom' && resource.startsWith('mailbox:'))) {
    return '请梳理近 3 天需要我回复的邮件，列出发件人、待办和截止时间，按紧急程度排序。' + cite;
  }
  if (id === 'wecom-dayuan' || (id === 'feishu' && resource.startsWith('chat:'))) {
    return '请归纳这个群近 24 小时的决定、待办和分歧，保留负责人及截止日期。' + cite;
  }
  const kind = wecomPageKind(id, resource, title);
  if (kind === 'sheet') return '请概括所选表格的关键数据，指出异常值和待跟进项，标注工作表及单元格范围。' + cite;
  const material = kind === 'doc' || id === 'feishu' ? '文档' : '文档或表格';
  return `请从所选${material}提取关键事实、结论和待办，区分已确认信息与推测。` + cite;
}

export type WorkSkill = SkillDraft & WorkTask & { icon: IconName; keywords: string };

export function matchingSkill(template: SkillDraft, library: Skill[]): Skill | 'custom' | undefined {
  const local = library.find(skill => skill.status === 'active' && skill.name === template.name);
  if (!local) return undefined;
  return local.body === template.body && local.whenToUse === template.whenToUse && !local.forHandoffs ? local : 'custom';
}

export const workSkills: readonly WorkSkill[] = [
  {
    name: '会后行动清单', kind: 'meeting', icon: 'check', keywords: '企业微信 企微 飞书 会议纪要 跟进',
    whenToUse: '把会议记录整理成决策和可追踪的行动项。',
    body: [
      '核对会议主题和日期，先列已经定下的决定，再按负责人汇总待办。',
      '每项写清行动、负责人、期限和来源。只有讨论、没有定论的内容单列为待核问题。',
      '区分承诺和建议。缺失的负责人或日期写“待核”，不推测，不向参会人发消息。',
    ].join('\n'),
    prompt: '请用「会后行动清单」整理这次会议的材料，标出需要我确认的问题。',
  },
  {
    name: '研发周报', kind: 'development', icon: 'bars', keywords: '码云 gitee github issue pr 合并请求 代码 项目进展',
    whenToUse: '从仓库变化中区分已交付、待合并和仍有阻塞的工作。',
    body: [
      '先写明仓库、时间段和实际读到的来源。按 Issue 编号关联 PR 和提交，合并重复信息。',
      '按已交付、仍在评审、阻塞与下一步分组。不要把打开的 PR 当成已合并，也不要把合并当作已发布。',
      '每项保留原链接和负责人。覆盖不全或权限不足时说明缺口，只准备汇报，不修改仓库。',
    ].join('\n'),
    prompt: '请按「研发周报」汇总本周进展和仍需我协调的阻塞，附上来源链接。',
  },
  {
    name: '群聊决策摘要', kind: 'chat', icon: 'users', keywords: '飞书 feishu lark 群聊摘要 群消息 讨论 待办',
    whenToUse: '从一段群讨论中找出最终决定、分歧和后续安排。',
    body: [
      '先标明可查到的群与时间范围。按议题整理，保留关键消息的时间、发言者和来源。',
      '同一件事多次变更时，标出最后一次明确确认的内容；未确认的不同意见保留为分歧。',
      '末尾列出尚未完成的动作和负责人。缺少消息时说明覆盖缺口，不替任何人表态或发消息。',
    ].join('\n'),
    prompt: '请用「群聊决策摘要」整理最近一天的讨论，指出哪些事已经定了、哪些还需要确认。',
  },
  {
    name: '会前准备简报', kind: 'prep', icon: 'calendar', keywords: '企业微信 日程 文件 文档 准备 提问',
    whenToUse: '根据日程和已有材料，准备一页会前简报。',
    body: [
      '写明会议目标和可用的材料来源。优先列出本次必须作出的决定，再概括背景。',
      '每项决定列出可选方案、已知影响和待补信息。标出材料中的冲突或过期数据。',
      '最后列出三个适合现场追问的问题。材料不足时先问，不读取未指定的应用，也不代发邀请。',
    ].join('\n'),
    prompt: '请用「会前准备简报」整理下一场会议需要的背景、待决策事项和现场问题。',
  },
];
