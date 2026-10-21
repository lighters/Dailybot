import { SKILL_BODY_MAX, SKILL_NAME_MAX, SKILL_WHEN_MAX } from '../../src/contracts/skills';

export type SkillDraft = { name: string; whenToUse: string; body: string };
/** Larger than any skill body, so a file is read whole before the limits are checked. */
export const SKILL_FILE_MAX_BYTES = 256 * 1024;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u;
const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/u, '$2');

/** `key: value` lines; a `>` / `|` block value takes the indented lines after it, joined by spaces. */
function frontmatterFields(header: string): Map<string, string> {
  const fields = new Map<string, string>();
  let block: string | undefined;
  for (const line of header.split(/\r?\n/u)) {
    if (block && /^\s+\S/u.test(line)) {
      fields.set(block, `${fields.get(block) ?? ''} ${line.trim()}`.trim());
      continue;
    }
    block = undefined;
    const at = line.indexOf(':');
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (/^[>|][-+]?$/u.test(value)) block = key;
    fields.set(key, block ? '' : unquote(value));
  }
  return fields;
}

/**
 * Reads an Agent Skills SKILL.md: `name` and `description` from the frontmatter become the name and when-to-use, the
 * rest becomes the steps. The result only fills the form; the user reviews it and saves through the usual checks.
 */
export function parseSkillFile(text: string): SkillDraft | { error: string } {
  const match = FRONTMATTER.exec(text.replace(/^\uFEFF/u, ''));
  if (!match) return { error: '文件开头需要 --- 包起来的 name 与 description' };
  const fields = frontmatterFields(match[1]!);
  const name = fields.get('name') ?? '';
  const whenToUse = fields.get('description') ?? '';
  const body = match[2]!.trim();
  if (!name || !whenToUse) return { error: '文件的 frontmatter 需要 name 与 description' };
  if (name.length > SKILL_NAME_MAX) return { error: `技能名称超过 ${SKILL_NAME_MAX} 字` };
  if (whenToUse.length > SKILL_WHEN_MAX) return { error: `description 超过 ${SKILL_WHEN_MAX} 字` };
  if (!body) return { error: '文件没有做法正文' };
  if (body.length > SKILL_BODY_MAX) return { error: `做法超过 ${SKILL_BODY_MAX} 字，请精简后再导入` };
  return { name, whenToUse, body };
}
