import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MessageContent } from '../web/src/MessageContent';

const render = (content: string) => renderToStaticMarkup(createElement(MessageContent, { content }));

describe('safe Markdown result tables', () => {
 it('renders a semantic table with alignments and existing inline formatting', () => {
  const html = render('前文\n\n| 项目 | **状态** | 来源 |\n| :--- | :---: | ---: |\n| A | `完成` | [原文](https://example.com/source) |\n\n后文');
  expect(html).toContain('<thead><tr>'); expect(html).toContain('<tbody><tr>'); expect(html).toContain('scope="col"');
  expect(html).toContain('text-align:left'); expect(html).toContain('text-align:center'); expect(html).toContain('text-align:right');
  expect(html).toContain('<strong>状态</strong>'); expect(html).toContain('<code>完成</code>'); expect(html).toContain('href="https://example.com/source"');
  expect(html).toContain('<p>前文</p>'); expect(html).toContain('<p>后文</p>'); expect(html).not.toContain('| :---');
  expect(html).toContain('class="markdown-table-scroll"'); expect(html).toContain('tabindex="0"');
 });
 it('supports optional boundary pipes, escaped cell pipes, inline code pipes, and ragged rows', () => {
  const html = render('表达式 | 说明\n--- | ---\n`a|b` | one\\|two\n缺少一格 |\n多出一格 | 保留 | 忽略');
  expect(html).toContain('<code>a|b</code>'); expect(html).toContain('<td>one|two</td>');
  expect(html).toContain('<td>缺少一格</td><td></td>'); expect(html).toContain('<td>多出一格</td><td>保留</td>'); expect(html).not.toContain('忽略');
 });
 it('preserves prose pipes, malformed table delimiters, and fenced source text', () => {
  const prose = render('普通文本 a | b\n| 列一 | 列二 |\n| -- | --- |\n| x | y |');
  expect(prose).not.toContain('<table'); expect(prose).toContain('<p>普通文本 a | b</p>'); expect(prose).toContain('<p>| -- | --- |</p>');
  const fence = render('```md\n| 列一 | 列二 |\n| --- | --- |\n| x | y |\n```\n后续文字');
  expect(fence).not.toContain('<table'); expect(fence).toContain('<pre><code data-language="md">| 列一 | 列二 |'); expect(fence).toContain('<p>后续文字</p>');
 });
 it('escapes HTML in cells and keeps unsafe links inert', () => {
  const html = render('| 输入 | 链接 |\n| --- | --- |\n| <img src=x onerror=alert(1)> | [危险](javascript:alert(1)) |');
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;'); expect(html).not.toContain('<img'); expect(html).not.toContain('href="javascript:');
  expect(html).toContain('[危险](javascript:alert(1))');
 });
});
