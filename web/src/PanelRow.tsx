import type { ReactNode } from 'react';

interface PanelRowTextProps {
  title: string;
  note: ReactNode;
  noteId?: string;
}

export function PanelRowText({ title, note, noteId }: PanelRowTextProps) {
  return (
    <span className="panel-row-main panel-row-text">
      <span className="panel-row-title">{title}</span>
      <small id={noteId}>{note}</small>
    </span>
  );
}

export function PanelRow({ title, note, noteId, className, children }: PanelRowTextProps & {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `panel-row ${className}` : 'panel-row'}>
      <PanelRowText title={title} note={note} noteId={noteId} />
      {children}
    </div>
  );
}
