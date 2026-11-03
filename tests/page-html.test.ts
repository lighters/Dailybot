import { expect, test } from 'vitest';
import { pageHtml } from '../src/artifacts/page-export.js';
import type { PageDetail } from '../src/contracts/pages.js';

function detail(content: string): PageDetail {
  return {
    content, simulated: false, versions: [],
    deliverable: {
      id: 'page:fixture', rootId: 'page:fixture', taskId: 'task:fixture', botId: 'bot:fixture',
      title: '报告 <草稿>', version: 3, createdAt: '2026-11-03T00:00:00.000Z',
    },
  };
}

test('HTML renders the selected immutable Markdown body as headings, paragraphs, lists and source links', () => {
  const selected = detail([
    '# 正文标题', '', '第一段 **重点**。', '续行原文。', '',
    '- 项目一', '- 项目二', '', '1. 步骤一', '2. 步骤二', '',
    '> 待核信息', '',
    '来源：[原始资料](https://example.com/report_(2026)?a=1&b=2) 和 [联系](mailto:editor@example.com)。',
    '直接来源（https://example.com/source_(2026)）。',
  ].join('\n'));
  const html = pageHtml(selected);
  expect(html).toContain('<title>报告 &lt;草稿&gt;</title>');
  expect(html).toContain('第 3 版');
  expect(html).toContain('<h1>正文标题</h1>');
  expect(html).toContain('<p>第一段 <strong>重点</strong>。');
  expect(html).toContain('续行原文。');
  expect(html).toContain('<ul><li>项目一</li><li>项目二</li></ul>');
  expect(html).toContain('<ol><li>步骤一</li><li>步骤二</li></ol>');
  expect(html).toContain('<blockquote>待核信息</blockquote>');
  expect(html).toContain('href="https://example.com/report_(2026)?a=1&amp;b=2"');
  expect(html).toContain('href="mailto:editor@example.com"');
  expect(html).toContain('href="https://example.com/source_(2026)"');
  expect(html).not.toContain('模拟 Provider');
  expect(html).not.toContain('文档被截断');
  expect(selected.content).toContain('# 正文标题');
});

test('HTML tables preserve escaped pipes, code pipes, alignment and cells beyond the header', () => {
  const html = pageHtml(detail([
    '| 名称 | 结果 |', '| :--- | ---: |',
    '| A \\| B | ``x|`y`` |', '| 最后一行 | 完整 | 多出的正文不能丢 |', '', '# 表后标题',
  ].join('\n')));
  expect(html).toContain('<table>');
  expect(html).toContain('<th scope="col" style="text-align:left">名称</th>');
  expect(html).toContain('<th scope="col" style="text-align:right">结果</th>');
  expect(html).toContain('A | B</td>');
  expect(html).toContain('<code>x|`y</code>');
  expect(html).toContain('多出的正文不能丢</td>');
  expect(html).toContain('<h1>表后标题</h1>');
});

test('code fences and code spans are literal, including nested shorter fences and hostile language names', () => {
  const html = pageHtml(detail([
    '````html" onmouseover="evil', '<script>alert(1)</script>', '```', '````', '',
    '内联 ``a`b <img src=x onerror=evil>``，\\*保留星号\\*。',
  ].join('\n')));
  expect(html).toContain('<pre><code data-language="html&quot; onmouseover=&quot;evil">');
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;\n```');
  expect(html).toContain('<code>a`b &lt;img src=x onerror=evil&gt;</code>');
  expect(html).toContain('*保留星号*');
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('<img');
});

test('raw HTML and unsafe Markdown URLs remain visible text, never executable markup', () => {
  const payloads = [
    '<script>window.__PAGE_EXECUTED__=true</script>', '<img src=x onerror="alert(1)">',
    '[危险](javascript:alert(1))', '[实体](javascript&#58;alert(1))', '[数据](data:text/html,evil)',
    '[相对](//example.com)', '[文件](file:///etc/passwd)', '[控制](java\tscript:alert(1))',
    '[引号](https://example.com/"onclick="evil)', '[安全](HTTPS://example.com/path)',
  ];
  const html = pageHtml(detail(payloads.join('\n\n')));
  expect(html).not.toMatch(/<(?:script|img)\b/i);
  expect(html).not.toMatch(/href="(?:javascript|data|file|\/\/)/i);
  expect(html).not.toMatch(/\s(?:onclick|onerror)="/i);
  expect(html).toContain('[危险](javascript:alert(1))');
  expect(html).toContain('[实体](javascript&amp;#58;alert(1))');
  expect(html).toContain('href="HTTPS://example.com/path"');
  expect(html).toContain('href="https://example.com/&quot;onclick=&quot;evil"');
});

test('simulation and truncation notices follow the selected detail, not a newer version', () => {
  const selected = detail('已保存正文尾字 END');
  selected.simulated = true;
  selected.deliverable.truncated = true;
  selected.versions = [{ ...selected.deliverable, version: 8, title: '另一版标题' }];
  const html = pageHtml(selected);
  expect(html).toContain('模拟 Provider：未进行真实专业分析');
  expect(html).toContain('文档被截断，内容不完整。');
  expect(html).toContain('第 3 版');
  expect(html).not.toContain('第 8 版');
  expect(html).not.toContain('另一版标题');
  expect(html).toContain('已保存正文尾字 END');
});

test('unsupported or incomplete Markdown stays readable instead of disappearing', () => {
  const html = pageHtml(detail('![图片](https://example.com/image.png)\n\n[未闭合](https://example.com\n\n尾段 & <原文>'));
  expect(html).toContain('![图片](https://example.com/image.png)');
  expect(html.replace(/<[^>]*>/g, '')).toContain('[未闭合](https://example.com');
  expect(html).toContain('尾段 &amp; &lt;原文&gt;');
});
