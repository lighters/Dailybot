import type { Deliverable } from '../../src/contracts/deliverable';
import { MessageContent } from './MessageContent';
import './page.css';

export function PageGlyph() {
  return (
    <svg
      width="24" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      <path d="M5 2h10l4 4v16H5zM14 2v5h5M8 17v2m4-6v6m4-9v9" />
    </svg>
  );
}

export interface PageCardProps {
  page: Deliverable;
  preview: string;
  updated?: boolean;
  onOpen: (page: Deliverable) => void;
}

export function PageCard({ page, preview, updated = false, onOpen }: PageCardProps) {
  if (updated) {
    return (
      <button className="page-card-updated" type="button" aria-label={`打开最新的${page.title}`} onClick={() => onOpen(page)}>
        <PageGlyph />
        <span><strong>{page.title}</strong><span>下方已更新</span></span>
      </button>
    );
  }
  return (
    <article className="page-card">
      <div className="page-card-preview" aria-hidden="true" inert>
        <MessageContent content={preview} />
      </div>
      <div className="page-card-footer">
        <PageGlyph />
        <span><strong>{page.title}</strong><small>{`Page · 第 ${page.version} 版`}</small></span>
        {(page.page?.simulated || page.truncated) && <span className="page-card-notice">
          {page.page?.simulated && <span>模拟成果，不是真实模型生成</span>}
          {page.truncated && <span>内容已截断，文档不完整</span>}
        </span>}
      </div>
      <button className="page-card-open" type="button" aria-label={`打开${page.title}`} onClick={() => onOpen(page)} />
    </article>
  );
}
