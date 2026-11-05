import type { BotDefinition } from '../../src/contracts/domain';

type StarterIcon = 'check' | 'calendar' | 'search' | 'arrow' | 'file' | 'pen' | 'clock';
interface Starter { label: string; icon: StarterIcon; draft: string }

const MEETING_STARTERS: Starter[] = [
  {
    label: '整理会议纪要',
    icon: 'check',
    draft: '把下面的会议记录整理成：决策、待办（负责人、截止日期）、待核问题。缺少的信息标“待核”，不要补全。\n\n【粘贴会议记录】',
  },
  {
    label: '准备一场会议',
    icon: 'calendar',
    draft: '帮我准备这场会议，给出议程和需要提前确认的问题。\n主题：【会议主题】\n参会人：\n想达成的结果：\n已有材料：',
  },
  {
    label: '写会后跟进',
    icon: 'arrow',
    draft: '根据下面的会议要点，写一条会后跟进消息，列出待办和负责人，语气简洁。\n\n【粘贴会议要点】',
  },
];

const RESEARCH_STARTERS: Starter[] = [
  {
    label: '整理一份资料',
    icon: 'search',
    draft: '整理下面的资料：列出关键事实、各自的出处，以及需要核实的问题。不确定的地方直接说明。\n\n【粘贴资料原文】',
  },
  {
    label: '对比两个方案',
    icon: 'check',
    draft: '对比下面两个方案的优缺点、成本和风险，最后给出建议和理由。\n方案 A：【描述方案 A】\n方案 B：',
  },
];

const MAIN_STARTERS: Starter[] = [
  {
    label: '准备会前简报',
    icon: 'file',
    draft: '根据下面的资料准备会前简报，列出需要拍板的事，缺少负责人和期限的保留待核。\n\n【粘贴会议资料】',
  },
  { label: '整理会议纪要', icon: 'pen', draft: MEETING_STARTERS[0].draft },
  {
    label: '跟进未完成的行动项',
    icon: 'clock',
    draft: '整理下面尚未完成的行动项，保留原负责人和期限，缺失项标为待核，并写出下一步。\n\n【粘贴行动项清单】',
  },
];

const GENERAL_STARTERS: Starter[] = [
  {
    label: '交代一件事',
    icon: 'check',
    draft: '帮我处理这件事。\n目标：【想要的结果】\n已有材料：\n希望的输出形式：',
  },
];

// Templates only set a name and purpose, so the role is read from those words.
export function startersFor(bot: BotDefinition): Starter[] {
  if (bot.isMain) return MAIN_STARTERS;
  const text = `${bot.name} ${bot.purpose}`;
  if (/会议|纪要|meeting/iu.test(text)) return MEETING_STARTERS;
  if (/研究|资料|来源|调研|research/iu.test(text)) return RESEARCH_STARTERS;
  return GENERAL_STARTERS;
}

const ALL_STARTERS = [...MEETING_STARTERS, ...RESEARCH_STARTERS, ...MAIN_STARTERS, ...GENERAL_STARTERS];
// Only the fields the starters themselves insert count as unfilled; ordinary text may use 【】 as quotation marks.
const PLACEHOLDERS = [...new Set(ALL_STARTERS.flatMap(starter => starter.draft.match(/【[^】]+】/gu) ?? []))];

export function firstPlaceholder(text: string): [number, number] | undefined {
  let found: [number, number] | undefined;
  for (const placeholder of PLACEHOLDERS) {
    const index = text.indexOf(placeholder);
    if (index >= 0 && (!found || index < found[0])) found = [index, index + placeholder.length];
  }
  return found;
}
