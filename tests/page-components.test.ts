import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Deliverable } from '../src/contracts/deliverable';
import { PageCard } from '../web/src/PageCard';
import { PageStage } from '../web/src/PageStage';

const page: Deliverable = {
  id: 'dlv:report', rootId: 'dlv:report', taskId: 'report', botId: 'main',
  title: '项目周报', version: 1, createdAt: '2026-11-03T09:00:00Z',
};
const unsafeMarkdown = '# 本周进展\n\n**待核**\n\n<script>alert(1)</script>\n\n[危险](javascript:alert)';
const noop = () => {};

function card(updated = false) {
  return renderToStaticMarkup(createElement(PageCard, { page, preview: unsafeMarkdown, updated, onOpen: noop }));
}

function stage(simulated = false, truncated = false, onReview?: (page: Deliverable) => void) {
  return renderToStaticMarkup(createElement(PageStage, {
    detail: { deliverable: { ...page, ...(truncated ? { truncated: true as const } : {}) },
      content: unsafeMarkdown, simulated, versions: [page] },
    onClose: noop, onExport: async () => {}, onReview,
  }));
}

describe('Page card', () => {
  it('renders a safe cropped Markdown preview and one named Page entry without an action footer', () => {
    const html = card();
    expect(html).toContain('class="page-card"');
    expect(html).toContain('<strong>待核</strong>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('aria-label="打开项目周报"');
    expect(html).toContain('Page · 第 1 版');
    expect(html.match(/<button /gu)).toHaveLength(1);
    expect(html).not.toMatch(/保存为成果|继续修改|下载|更多/);
  });

  it('keeps simulated and truncated provenance visible outside the clipped preview', () => {
    const html = renderToStaticMarkup(createElement(PageCard, {
      page: { ...page, page: { content: unsafeMarkdown, simulated: true }, truncated: true },
      preview: unsafeMarkdown, onOpen: noop,
    }));
    expect(html).toContain('模拟成果，不是真实模型生成');
    expect(html).toContain('内容已截断，文档不完整');
  });

  it('collapses an updated preview to a single entry for the supplied latest Page', () => {
    const html = card(true);
    expect(html).toContain('下方已更新');
    expect(html).toContain('打开最新的项目周报');
    expect(html).not.toContain('本周进展');
    expect(html.match(/<button /gu)).toHaveLength(1);
  });
});

describe('Page Stage', () => {
  it('places the history link beside the edition without adding a header action', () => {
    const html = stage(false, false, noop);
    const [header, body] = html.split('</header>');
    expect(header.match(/<button /gu)).toHaveLength(2);
    expect(body).toMatch(/page-document-byline[^]*第 1 版[^]*>历史与管理<\/button>/u);
  });

  it('keeps only title, Share and close in the header and renders safe Markdown without a second composer', () => {
    const html = stage();
    expect(html).toContain('aria-label="文档阅读"');
    expect(html).toContain('<h1');
    expect(html).toContain('>项目周报</h1>');
    expect(html).toContain('>Share</button>');
    expect(html).toContain('aria-label="关闭文档"');
    expect(html.match(/<button /gu)).toHaveLength(2);
    expect(html).toContain('<strong>待核</strong>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toMatch(/<textarea|<input|contenteditable|版本工具|编辑文档/);
    expect(html).not.toContain('模拟成果');
  });

  it('states simulated and incomplete output honestly when those flags are set', () => {
    const html = stage(true, true);
    expect(html).toContain('模拟成果，不是真实模型生成');
    expect(html).toContain('内容已截断，文档不完整');
  });
});
