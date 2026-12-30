import { expect, it } from 'vitest';
import { checkMeetingClaims } from '../src/meetings/claims.js';

const action = '- 行动项：清单｜负责人：小禾｜期限：周四';
const quote = '清单顺延至周四，仍由小禾负责。';
const old = '由小禾在周三前提交清单。';
const source = (content: string) => ({ content });
const pending = { text: false, owner: false, due: false };
const matched = { text: true, owner: true, due: true };

it('requires one verbatim sentence and locates it without forwarding adjacent private text', () => {
  const review = checkMeetingClaims(action, [source('私密📝。\n' + quote + '另有安排。')]);
  expect(review.rows).toEqual([{
    claim: { kind: 'action', text: '清单', owner: '小禾', due: '周四' },
    match: matched, quotes: [{ source: 0, offset: 6, line: 2, text: quote }],
  }]);
  expect(JSON.stringify(review)).not.toMatch(/私密|另有安排/);
});

it('supports labelled lists, decisions and tables without inferring a date or joining unrelated sentences', () => {
  const reply = [
    '## 例会纪要', '决定：继续灰度。', '行动：提交清单；责任人：小禾；截止：周三',
    '| 行动项 | 负责人 | 期限 |', '|---|---|---|', '| 提交预算 | 小乔 | 周五 |', '| 复查 | 待核 | 待核 |',
  ].join('\n');
  const text = '决定：继续灰度。' + old + '提交预算，负责人为小乔。其他工作截止周五。复查，期限待定。';
  const { rows } = checkMeetingClaims(reply, [source(text)]);
  expect(rows).toHaveLength(4);
  expect(rows[0]).toMatchObject({ claim: { kind: 'decision', text: '继续灰度' }, match: { text: true } });
  expect(rows[1].match).toEqual(matched);
  expect(rows[2].match).toEqual({ ...matched, due: false });
  expect(rows[3].match).toEqual(pending);
});

it.each([
  ['proposal', '建议清单顺延至周四，仍由小禾负责。'],
  ['negative', '清单不由小禾负责，截止周四。'],
  ['question', '清单顺延至周四，仍由小禾负责？'],
  ['multi-action', '清单由小乔负责，预算由小禾负责，截止周四。'],
  ['unrelated', '清单未提交。预算由小禾负责，截止周四。'],
  ['wrong owner and date', '清单由小禾子负责，截止周五。'],
])('does not endorse %s as a verified owner or date', (_name, text) => {
  const { rows } = checkMeetingClaims(action, [source(text)]);
  expect(rows[0].match).toMatchObject({ owner: false, due: false });
});

it('marks conflicts across the current sources and shows both passages without voting by frequency', () => {
  const { rows } = checkMeetingClaims(action, [source(old.repeat(7)), source(quote)]);
  expect(rows[0]).toMatchObject({
    conflict: true, match: { text: true, owner: true, due: false },
    quotes: [{ source: 0, offset: 0, text: old }, { source: 1, offset: 0, text: quote }],
  });
});

it('does not carry last week’s due date into an extension without a date', () => {
  const { rows } = checkMeetingClaims(action, [source(old), source('清单顺延，仍由小禾负责。')]);
  expect(rows[0].match.due).toBe(false);
  expect(rows[0].quotes).toHaveLength(2);
});

it('keeps unsupported claims pending even with invented citations and forbids partial reads as proof', () => {
  const claim = action + '\n来源：第2版，已核实。';
  for (const documents of [[], [{ content: quote, partial: true }], [source('别的事情。')]]) {
    const { rows } = checkMeetingClaims(claim, documents);
    expect(rows[0].match).toEqual(pending);
  }
});

it('does not turn ambiguous decisions or quoted sample output into confirmed actions', () => {
  const reply = ['```', action, '```', '> ' + action, '决定：发布。'].join('\n');
  const { rows } = checkMeetingClaims(reply, [source('决定：暂缓发布。' + quote)]);
  expect(rows).toHaveLength(1);
  expect(rows[0].match.text).toBe(false);
});

it.each([
  '清单由小禾负责，预算截止周四。',
  '清单由小禾负责、另一项在周四前完成。',
  '示例：清单顺延至周四，仍由小禾负责。',
  '清单由小禾负责，截止周四，仍待讨论。',
  '清单由小禾负责，截止周四，已撤销。',
  '清单交付人：小禾，周四前采购预算。',
])('keeps unsupported associations pending in %s', text => {
  const { rows } = checkMeetingClaims(action, [source(text)]);
  expect(rows[0].match).toEqual(pending);
});

it.each(['尚未决定：先试点。', '反例决定：先试点。', '不通过，决定：先试点。', '先试点。'])('requires an explicit decision in %s', text => {
  const { rows } = checkMeetingClaims('决定：先试点', [source(text)]);
  expect(rows[0].match.text).toBe(false);
});

it('does not display secret-bearing sentences or extract arbitrary lines from one-character fields', () => {
  const secret = '清单负责人：小禾，截止周四，详见 https://example.com/?scode=private';
  const { rows } = checkMeetingClaims(action + '\n行动项：另', [source(secret + '\n另外一条无关信息。')]);
  expect(rows[0]).toMatchObject({ match: pending, quotes: [], omitted: true });
  expect(rows[1]).toMatchObject({ match: pending, quotes: [] });
});

it('matches explicit labelled rows including week qualifiers and a precise original line', () => {
  const message = '本周决定：清单，负责人：小禾，截止日：周四。';
  const { rows } = checkMeetingClaims(action, [source('📝记录\n\n' + message)]);
  expect(rows[0]).toMatchObject({ match: matched, quotes: [{ line: 3, offset: 6, text: message }] });
});

it('supports explicit transfers without assuming unspecified dates', () => {
  const { rows } = checkMeetingClaims(action, [source('本周清单改由小禾负责。')]);
  expect(rows[0].match).toEqual({ text: true, owner: true, due: false });
});

it('keeps progress separate from decisions and does not promote a trailing name to a confirmed assignee', () => {
  const reply = '进展：已完成补丁内容提交。\n决定：已完成补丁内容提交。\n行动项：检查编译结果｜负责人：小周｜期限：周五';
  const original = '- 已完成补丁内容提交\n- 检查编译结果 小周';
  const result = checkMeetingClaims(reply, [source(original)]);
  expect(result.rows).toHaveLength(3);
  expect(result.rows[0]).toMatchObject({ claim: { kind: 'progress' }, match: { text: true }, quotes: [{ line: 1 }] });
  expect(result.rows[1].match).toEqual(pending);
  expect(result.rows[2]).toMatchObject({ match: { text: true, due: false, owner: false }, quotes: [{ line: 2 }] });
  const pendingOwner = checkMeetingClaims(reply.replace('小周', '待核'), [source(original)]);
  expect(pendingOwner.rows[2].match).toEqual({ text: true, due: false, owner: false });
  const conflict = checkMeetingClaims('行动项：检查编译结果｜负责人：待核｜期限：待核', [source('- 检查编译结果 暂缓执行')]);
  expect(conflict.rows[0].match).toEqual(pending);
  for (const example of ['- 预计已完成补丁内容提交', '- 计划：已完成补丁内容提交', '- 已完成补丁内容提交，等待测试',
    '尚未确认是否已完成补丁内容提交', '- **示例** 已完成补丁内容提交']) {
    expect(checkMeetingClaims(reply, [source(example)]).rows[0].match.text).toBe(false);
  }
});

it('matches a labelled list item without dropping the marker in the original or trusting a username', () => {
  const text = '1. ' + quote;
  const row = checkMeetingClaims(action, [source(text)]).rows[0];
  expect(row.match).toEqual(matched);
  expect(row.quotes[0].text).toBe(text);
  expect(checkMeetingClaims(action, [source('- 清单 小禾与小乔')]).rows[0].match).toEqual(pending);
});

it('does not take fenced examples for evidence and retains original offsets after a mixed code block', () => {
  const reply = '进展：已完成补丁内容提交\n' + action;
  const example = '  ~~~~text\r\n- 已完成补丁内容提交\r\n~~~\r\n📝' + quote + '\n  ~~~~\n';
  const result = checkMeetingClaims(reply, [source(example + quote)]);
  expect(result.rows[0]).toMatchObject({ match: pending, quotes: [] });
  expect(result.rows[1]).toMatchObject({ match: matched, quotes: [{ text: quote, offset: example.length, line: 6 }] });
  const ticks = '\x60\x60\x60';
  expect(checkMeetingClaims(action, [source(ticks + 'text\n' + quote + '\n' + ticks)]).rows[0].quotes).toEqual([]);
});

it('does not silently select the first of two conflicting labels supplied by the assistant', () => {
  const reply = action + '｜负责人：小乔｜截止日：周五';
  const { rows } = checkMeetingClaims(reply, [source(quote)]);
  expect(rows[0].match).toEqual({ text: true, owner: false, due: false });
});
