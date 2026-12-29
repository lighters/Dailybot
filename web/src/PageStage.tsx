import { ResultPractice } from './ResultPractice';
import { pageNotices, pageVersionLabel } from '../../src/contracts/page-facts';
import { useEffect, useId, useRef, useState } from 'react';
import type { PageDetail } from '../../src/contracts/pages';
import { Icon } from './icons';
import { documentSections, MessageContent } from './MessageContent';
import { useFocusReturn } from './modal';
import { useDismiss } from './popover';
import { PageGlyph } from './PageCard';
import { TaskSteps } from './TaskSteps';
import { MeetingEvidence } from './MeetingEvidence';
import './page.css';

export interface PageStageProps {
  detail: PageDetail;
  onClose: () => void;
  onExport: (format: 'md' | 'html') => Promise<void>;
  onReview?: (result: PageDetail['deliverable']) => void;
}

const EXPORT_ERROR = '下载失败，请重试。文档仍保留在这里。';

export function PageStage({ detail, onClose, onExport, onReview }: PageStageProps) {
  const { deliverable, content, simulated } = detail;
  const { rootId } = deliverable;
  const title = /^#\s+(.+)\r?\n?/u.exec(content);
  const body = title?.[1].trim() === deliverable.title ? content.slice(title[0].length).trimStart() : content;
  const sections = documentSections(body);
  const [shareOpen, setShareOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const shareRoot = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const documentScroll = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const currentPage = useRef(deliverable.id);
  currentPage.current = deliverable.id;
  const titleId = useId();
  const menuId = useId();
  const documentId = useId();
  useDismiss(shareRoot, shareOpen, () => setShareOpen(false));
  useFocusReturn('.bot-heading, .group-heading, [data-focus-fallback]');
  useEffect(() => { closeButton.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    setShareOpen(false);
    setError('');
    documentScroll.current?.scrollTo({ top: 0 });
  }, [rootId]);

  async function exportPage(format: 'md' | 'html') {
    if (pending.current) return;
    const pageId = deliverable.id;
    pending.current = true;
    setExporting(true);
    setError('');
    try {
      await onExport(format);
      if (currentPage.current === pageId) setShareOpen(false);
    } catch {
      if (currentPage.current === pageId) setError(EXPORT_ERROR);
    } finally {
      pending.current = false;
      setExporting(false);
    }
  }

  return (
    <section className="page-stage" aria-label="文档阅读" aria-labelledby={titleId}>
      <header className="page-stage-header">
        <span className="page-stage-glyph"><PageGlyph /></span>
        <h1 id={titleId} title={deliverable.title}>{deliverable.title}</h1>
        <div className="page-share" ref={shareRoot}>
          <button
            className="page-share-trigger" type="button" aria-haspopup="menu" aria-expanded={shareOpen}
            aria-controls={menuId} onClick={() => setShareOpen(open => !open)}
          >
            <svg
              width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
            >
              <path d="M7 9H4v12h16V9h-3M12 16V2m-5 5 5-5 5 5" />
            </svg>
            Share</button>
          {shareOpen && (
            <div className="page-share-menu" id={menuId} role="menu" aria-label="导出这份文档" aria-busy={exporting}>
              <strong>导出这份文档</strong>
              <p>仅保存到本机，不公开分享</p>
              <button type="button" role="menuitem" aria-disabled={exporting} onClick={() => void exportPage('md')}>
                <Icon name="download" />下载 Markdown
              </button>
              <button type="button" role="menuitem" aria-disabled={exporting} onClick={() => void exportPage('html')}>
                <Icon name="download" />下载 HTML
              </button>
              {exporting && <p role="status">正在准备下载…</p>}
            </div>
          )}
        </div>
        <button ref={closeButton} className="page-stage-close" type="button" aria-label="关闭文档" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {error && <p className="page-export-error" role="alert">{error}</p>}
      <div className="page-document-scroll" ref={documentScroll}>
        <div className="page-document-layout">
        {sections.length > 0 && <nav className="page-side-contents" aria-label="文档目录">
          <p>本文内容</p>
          {sections.map(section => <a
            key={section.line}
            href={`#${documentId}-${section.line}`}
            onClick={event => {
              event.preventDefault();
              const target = document.getElementById(`${documentId}-${section.line}`);
              target?.scrollIntoView({ block: 'start', behavior: 'instant' });
              target?.focus({ preventScroll: true });
            }}
          >{section.title}</a>)}
        </nav>}
        <article className="page-document" aria-label={deliverable.title}>
          <h1>{deliverable.title}</h1>
          <p className="page-document-byline">
            <span>{[pageVersionLabel(deliverable.version), ...pageNotices({
              simulated, truncated: detail.truncated ?? deliverable.truncated,
            })].join(' · ')}</span>
            {onReview && <button type="button" onClick={() => onReview(deliverable)}>历史与管理</button>}
          </p>
          {detail.appSource && !!detail.appReadSteps?.length &&
            <aside className="page-app-reads" aria-label="本版任务的读取记录">
              <TaskSteps task={{
                taskId: deliverable.taskId, appSource: detail.appSource, appSourceReceipt: detail.appSourceReceipt,
              }} steps={detail.appReadSteps}/>
            </aside>}
          {detail.meetingEvidence &&
            <MeetingEvidence taskId={deliverable.taskId} botId={deliverable.botId} online={!!detail.appSource} />}
          <MessageContent content={body} documentId={documentId} showContents={false} />
          <ResultPractice result={deliverable} facts={detail} />
        </article>
        </div>
      </div>
    </section>
  );
}
