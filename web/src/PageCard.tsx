import { useId } from 'react';
import type { TaskRecord } from '../../src/contracts/domain';
import { pageFacts, pageNotices, pageVersionLabel } from '../../src/contracts/page-facts';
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
  task?: TaskRecord;
  updated?: boolean;
  onOpen: (page: Deliverable) => void;
}

export function PageCard({ page, task, preview, updated = false, onOpen }: PageCardProps) {
  const descriptionId = useId();
  const version = pageVersionLabel(page.version);
  const notices = pageNotices(pageFacts(page, task));
  if (updated) {
    return (
      <button
        className="page-card-updated" type="button" aria-label={`打开最新的${page.title}`}
        aria-describedby={descriptionId} onClick={() => onOpen(page)}
      >
        <PageGlyph />
        <span>
          <strong>{page.title}</strong>
          <span id={descriptionId}>{['下方已更新', version, ...notices].join(' · ')}</span>
        </span>
      </button>
    );
  }
  return (
    <article className="page-card">
      <div className="page-card-preview" aria-hidden="true" inert>
        <MessageContent content={preview} />
      </div>
      <div className="page-card-footer" id={descriptionId}>
        <PageGlyph />
        <span><strong>{page.title}</strong><small>{`Page · ${version}`}</small></span>
        {notices.length > 0 && <span className="page-card-notice">
          {notices.map(notice => <span key={notice}>{notice}</span>)}
        </span>}
      </div>
      <button
        className="page-card-open" type="button" aria-label={`打开${page.title}`}
        aria-describedby={descriptionId} onClick={() => onOpen(page)}
      />
    </article>
  );
}
