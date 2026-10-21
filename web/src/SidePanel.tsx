import type { ReactNode } from 'react';
import { Icon } from './icons';
import { panelSection, type PanelSection } from './panel';

type SidePanelProps = {
  section: PanelSection;
  onClose: () => void;
  /** Buttons that belong to this section, shown before close. */
  actions?: ReactNode;
  children: ReactNode;
};

/** The one panel beside the chat: the section's title when it has one, that section's actions, close, content. */
export function SidePanel({ section, onClose, actions, children }: SidePanelProps) {
  const { title, titled } = panelSection(section);
  return (
    <aside className={titled ? 'side-panel' : 'side-panel untitled'} aria-label={title}>
      <div className="panel-top">
        {titled && <h2 className="panel-title">{title}</h2>}
        {actions}
        <button className="panel-round" aria-label="关闭面板" onClick={onClose}><Icon name="close"/></button>
      </div>
      <div className="panel-scroll">{children}</div>
    </aside>
  );
}
