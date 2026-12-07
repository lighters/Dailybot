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

describe('bare web addresses in messages', () => {
  const block = (html: string) => `<div class="markdown-content">${html}</div>`;
  const link = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;

  it('turns a pasted http or https address into a link that opens outside the app', () => {
    expect(render('看看 https://github.com/lighters/Dailybot')).toBe(block(`<p>看看 ${link('https://github.com/lighters/Dailybot')}</p>`));
    expect(render('http://example.com/a?b=1&c=2#d')).toBe(block(`<p>${link('http://example.com/a?b=1&amp;c=2#d')}</p>`));
  });

  it('leaves out trailing punctuation, following Chinese text and an unmatched closing bracket', () => {
    expect(render('地址是 https://github.com。')).toBe(block(`<p>地址是 ${link('https://github.com')}。</p>`));
    expect(render('见 https://example.com/x, 然后')).toBe(block(`<p>见 ${link('https://example.com/x')}, 然后</p>`));
    expect(render('https://github.com看一下')).toBe(block(`<p>${link('https://github.com')}看一下</p>`));
    expect(render('（https://example.com/a）')).toBe(block(`<p>（${link('https://example.com/a')}）</p>`));
    expect(render('(see https://example.com/a)')).toBe(block(`<p>(see ${link('https://example.com/a')})</p>`));
    expect(render('https://en.wikipedia.org/wiki/Foo_(bar)')).toBe(block(`<p>${link('https://en.wikipedia.org/wiki/Foo_(bar)')}</p>`));
  });

  it('links addresses in list items and table cells', () => {
    expect(render('- https://example.com/one')).toContain(link('https://example.com/one'));
    expect(render('| 来源 |\n| --- |\n| https://example.com/t |')).toContain(link('https://example.com/t'));
  });

  it('keeps code, other protocols and Markdown links as they were', () => {
    expect(render('`https://example.com/code`')).toBe(block('<p><code>https://example.com/code</code></p>'));
    expect(render('javascript:alert(1) ftp://example.com file:///etc/passwd')).not.toContain('<a');
    const markdownLink = '<a href="https://github.com" target="_blank" rel="noopener noreferrer">GitHub</a>';
    expect(render('[GitHub](https://github.com)')).toBe(block(`<p>${markdownLink}</p>`));
    expect(render('https://')).toBe(block('<p>https://</p>'));
  });
});

describe('bare web addresses after review', () => {
  const block = (html: string) => `<div class="markdown-content">${html}</div>`;
  const link = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;

  it('leaves an unmatched closing square bracket and a trailing asterisk outside the link', () => {
    expect(render('参考 [https://example.com]')).toBe(block(`<p>参考 [${link('https://example.com')}]</p>`));
    expect(render('http://[::1]:4317/a')).toBe(block(`<p>${link('http://[::1]:4317/a')}</p>`));
    expect(render('见 https://x.com/a*')).toBe(block(`<p>见 ${link('https://x.com/a')}*</p>`));
  });

  it('accepts uppercase schemes like Markdown links do', () => {
    expect(render('HTTP://EXAMPLE.COM')).toBe(block(`<p>${link('HTTP://EXAMPLE.COM')}</p>`));
  });

  it('does not merge a Markdown link with a refused protocol into one web link', () => {
    expect(render('[https://good.com](ftp://x)')).toBe(block('<p>[https://good.com](ftp://x)</p>'));
  });

  it('does not link an address without a host', () => {
    expect(render('https://@ 和 https://.')).not.toContain('<a');
  });

  it('stays fast on long runs of punctuation after an address', () => {
    const started = performance.now();
    render(`https://x/${'.'.repeat(50_000)}a`);
    render(`https://x/${')'.repeat(20_000)}`);
    render(`https://x/${').'.repeat(20_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

it('chat links an explicit URL but preserves a bare domain and literal bold text', () => {
  const content = 'github.com/x **https://example.org/bold** https://example.org/plain';
  const html = render(content);
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain('href="https://example.org/plain"');
  expect(html).toContain('<strong>https://example.org/bold</strong>');
  expect(html).toContain('github.com/x');
});
