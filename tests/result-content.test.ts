import { expect, test } from 'vitest';
import { compareResultLines } from '../web/src/result-diff';
import { resultDocument } from '../web/src/ResultDocument';

test('a revised owner and deadline stand out without marking unchanged decisions as changed', () => {
  const before = '# 周报\n结论：保持灰度\n负责人：林宁\n期限：待核\n来源：纪要 v1';
  const after = '# 周报\n结论：保持灰度\n负责人：周岚\n期限：11月3日\n来源：纪要 v1';
  const diff = compareResultLines(before, after);
  expect(diff.filter(line => line.kind === 'removed').map(line => line.text)).toEqual(['负责人：林宁', '期限：待核']);
  expect(diff.filter(line => line.kind === 'added').map(line => line.text)).toEqual(['负责人：周岚', '期限：11月3日']);
  expect(diff.filter(line => line.kind === 'same').map(line => line.text)).toContain('结论：保持灰度');
});

test('comparison handles empty, repeated, unchanged and large replies without losing content', () => {
  expect(compareResultLines('相同', '相同')).toEqual([{ kind: 'same', text: '相同' }]);
  expect(compareResultLines('', '新增')).toEqual([{ kind: 'added', text: '新增' }]);
  const before = Array.from({ length: 1500 }, (_, i) => `原文${i}`).join('\n');
  const after = before + '\n新结论';
  const diff = compareResultLines(before, after);
  expect(diff.filter(line => line.kind !== 'removed').map(line => line.text).join('\n')).toBe(after);
  expect(diff.filter(line => line.kind !== 'added').map(line => line.text).join('\n')).toBe(before);
});

test('the printable document preserves tables, uncertain dates and simulation notice without executing supplied HTML', () => {
  const html = resultDocument({
    title: '<script>alert(1)</script>', version: 2, savedAt: '2026-10-20T00:00:00Z', simulated: true,
    content: '# 合成周报\n\n| 负责人 | 期限 |\n|---|---|\n| 待核 | 待核 |\n\n<script>alert(2)</script>',
  });
  expect(html).toContain('<table');
  expect(html).toContain('待核');
  expect(html).toContain('模拟');
  expect(html).toContain('第 2 版');
  expect(html).not.toContain('<script>');
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('@media print');
});
