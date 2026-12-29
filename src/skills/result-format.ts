import type { SkillInput } from './service.js';

// Only these fixed labels can enter a draft. Unknown headings, all table cells, links and body text stay in the source.
const ROLES = [
  ['结论', '先给出判断，再说明依据'], ['摘要', '概括最重要的发现'], ['背景', '交代范围和前提'],
  ['目标', '说明期望的结果和衡量方式'], ['进展', '列出已完成的工作和结果'], ['风险', '说明潜在阻碍及影响'],
  ['问题', '列出尚未解决的问题'], ['建议', '说明建议和理由'], ['下一步', '写明具体行动、负责人和时间'],
  ['行动项', '写明具体行动、负责人和时间'], ['待办', '列出待办和期限'], ['待确认', '列出需核实的信息'],
  ['决议', '区分已决定和仍在讨论的事项'],
];
const BULLET = /^[-*+]\s+\S/u;
const ORDERED = /^\d+[.、)]\s+\S/u;
const cells = (line: string) => line.replace(/^\||\|$/gu, '').split('|').map(cell => cell.trim());

function block(lines: string[], standalone: boolean) {
  if (!lines.length) return;
  if (lines.some(line => line.includes('|'))) {
    if (lines.length < 3) return;
    const rule = cells(lines[1]);
    if (rule.length < 2 || rule.length > 10 || !rule.every(cell => /^:?-{3,}:?$/u.test(cell))) return;
    if (!lines.every(line => cells(line).length === rule.length)) return;
    return { label: `${rule.length} 列表格`, recipe: `用 ${rule.length} 列表格对照各项，首行写清列名，每项一行` };
  }
  const enough = !standalone || lines.length >= 3;
  if (enough && lines.every(line => BULLET.test(line))) return { label: '要点', recipe: '要点用短横线分条列出' };
  if (enough && lines.every(line => ORDERED.test(line))) return { label: '步骤', recipe: '按执行顺序编号，每一步说明具体动作' };
  if (!standalone && !lines.some(line => BULLET.test(line) || ORDERED.test(line))) {
    return { label: '短文', recipe: '用简短段落表述' };
  }
}

/** A small, deliberately closed set of reusable Markdown shapes. No excerpts, text hashes, prompts or model calls. */
export function resultFormat(content: string): SkillInput | undefined {
  const lines = content.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.some(line => /^(?:```|~~~|>|#{3,}\s)/u.test(line))) return;
  if (/^#\s/u.test(lines[0]) && !lines.slice(1).some(line => /^#\s/u.test(line))) lines.shift();
  const guard = '只使用本次提供的材料，缺失的信息标为“待确认”。';
  const headings = lines.flatMap((line, index) => /^#{1,2}\s/u.test(line) ? [index] : []);
  if (!headings.length) {
    const kind = block(lines, true);
    if (!kind) return;
    const name = kind.label.endsWith('表格') ? kind.label : kind.label + '清单';
    return { name, whenToUse: `用户要求用${name}整理材料时`, body: `${guard}\n用一行标题概括主题。${kind.recipe}。` };
  }
  if (headings[0] !== 0 || headings.length < 2 || headings.length > 6) return;
  const labels = [];
  const steps = [];
  for (const [index, start] of headings.entries()) {
    const line = lines[start];
    if (line.startsWith('##') !== lines[0].startsWith('##')) return;
    const kind = block(lines.slice(start + 1, headings[index + 1]), false);
    if (!kind) return;
    const heading = line.replace(/^#+\s+/u, '');
    const role = ROLES.find(([title]) => title === heading);
    labels.push(role?.[0] ?? kind.label.replace('表格', ''));
    const instruction = role ? `“${role[0]}”部分，${role[1]}` : `第 ${index + 1} 节`;
    steps.push(`${index + 1}. ${instruction}，${kind.recipe}。`);
  }
  const name = `${headings.length} 节简报 · ${labels.join('、')}`;
  return {
    name, whenToUse: `用户需要按“${labels.join('、')}”的顺序整理简报时`,
    body: [guard, '用一级标题概括主题，按以下顺序分节，每节加二级标题。', ...steps].join('\n'),
  };
}
