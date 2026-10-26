import { expect, test } from 'vitest';
import { parseCase, report, runCase } from '../evals/run.js';

// E1: the runner itself must say pass for a true case, fail with a readable reason for a false one, and never count a
// case the offline model cannot show as passed.
const HANDOFF = `# 两位助手按顺序交办

\`\`\`json
{
  "bots": [{ "name": "会议", "purpose": "整理会议纪要" }, { "name": "研究", "purpose": "核对风险" }],
  "send": { "to": "主助手", "content": "让会议助手整理行动项，再请研究助手列出风险" },
  "expect": {
    "status": "succeeded",
    "children": [{ "bot": "会议", "prompt": "整理行动项" }, { "bot": "研究", "prompt": "列出风险" }]
  }
}
\`\`\`
`;

test('一个应当通过的用例判为通过，并记下请求数', async () => {
  const result = await runCase(parseCase('pass', HANDOFF));
  expect(result).toMatchObject({ verdict: 'pass', notes: [] });
  expect(result.requests).toBeGreaterThan(0);
});

test('判据不成立时判为失败，并写明哪里不对', async () => {
  const wrong = HANDOFF.replace('"prompt": "列出风险"', '"prompt": "核对来源"').replace('"status": "succeeded"', '"status": "failed"');
  const result = await runCase(parseCase('fail', wrong));
  expect(result.verdict).toBe('fail');
  expect(result.notes).toEqual(['任务状态是 succeeded，应为 failed', '第 2 位的目标是“列出风险”']);
});

test('Faux 不覆盖的用例不运行，报告里不算通过', async () => {
  const skipped = HANDOFF.replace('"bots"', '"faux": "需要真实模型提出命令", "bots"');
  const result = await runCase(parseCase('skip', skipped));
  expect(result).toEqual({ id: 'skip', title: '两位助手按顺序交办', verdict: 'not-covered', notes: ['需要真实模型提出命令'] });
  expect(report([result], 'abc1234', new Date('2026-10-25T00:00:00Z'))).toContain('通过 0，失败 0，Faux 不覆盖 1');
});

test('缺少判据块的用例文件直接报错', () => {
  expect(() => parseCase('broken', '# 没有判据')).toThrow('缺少一级标题或 json 判据块');
});

test('cards 判据核对这条消息生成的确认卡；少了或多了都写明', async () => {
  const card = `# 所有助手都记住

\`\`\`json
{
  "send": { "to": "主助手", "content": "所有助手都记住：我在上海工作" },
  "expect": { "status": "succeeded", "cards": ["所有助手记住：我在上海工作"] }
}
\`\`\`
`;
  expect(await runCase(parseCase('card', card))).toMatchObject({ verdict: 'pass', notes: [] });
  const wrong = card.replace('"cards": ["所有助手记住：我在上海工作"]', '"cards": []');
  expect((await runCase(parseCase('card-wrong', wrong))).notes).toEqual(['生成的确认卡是“所有助手记住：我在上海工作”，应为“无”']);
});
