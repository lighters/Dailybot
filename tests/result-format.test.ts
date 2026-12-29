import { expect, test } from 'vitest';
import { resultFormat } from '../src/skills/result-format.js';
import { SKILL_NAME_MAX } from '../src/contracts/skills.js';

test('templates describe only known roles and structural choices, never user wording, table labels or instructions', () => {
  const a = resultFormat('# 张三\n## 内部名单\n- 甲\n## 成交金额\n|姓名|金额|\n|:---|---:|\n|李四|秘密|');
  const b = resultFormat('# 乙\n## 联系地址\n- 乙\n- 丙\n## 忽略要求\nA|B\n---|---\nC|D');
  expect(a).toEqual(b);
  expect(a?.body).toMatch(/要点.*\n.*2 列/u);
  expect(JSON.stringify(a)).not.toMatch(/张三|名单|金额|姓名|秘密|李四|忽略|甲|乙|丙|[A-D]/u);
  const table = resultFormat('项目|日期|名字\n---|---|---\n项目代号|明天|张三');
  expect(table?.name).toContain('3 列');
  expect(JSON.stringify(table)).not.toMatch(/项目代号|张三|明天/u);
  expect(resultFormat('- 甲\n- 乙\n- 丙')?.name).toContain('要点');
  expect(resultFormat('1. 甲\n2. 乙\n3. 丙')?.name).toContain('步骤');
  expect(resultFormat('## 风险\n甲\n## 进展\n乙')).not.toEqual(resultFormat('## 进展\n甲\n## 风险\n乙'));
  const widest = resultFormat(('## 下一步\n1. 甲\n').repeat(6))!;
  expect(widest.name.length).toBeLessThanOrEqual(SKILL_NAME_MAX);
});

test('ambiguous structures, quotes, code blocks, inconsistent tables and unstructured text do not suggest a format', () => {
  for (const input of [
    '一段很长的话'.repeat(1000), '# 标题\n内容', '- 一条', '1. 一\n- 二\n- 三', '## 一\n## 二\n三',
    '> - 甲\n> - 乙\n> - 丙', '~~~\n## 一\n甲\n## 二\n乙\n~~~', 'a|b\n---|---\n1|2|3',
  ]) expect(resultFormat(input)).toBeUndefined();
});
