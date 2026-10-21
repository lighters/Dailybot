import type { ReactNode } from 'react';
import { Icon } from './icons';
import { panelSection, type PanelSection } from './panel';

type SidePanelProps = {
  section: PanelSection;
  onClose: () => void;
  /** Buttons that belong to this section, shown between the title and close. */
  actions?: ReactNode;
  children: ReactNode;
};

/** The one panel beside the chat: its section's title, that section's actions, close, and the content. */
export function SidePanel({ section, onClose, actions, children }: SidePanelProps) {
  const { title } = panelSection(section);
  return (
    <aside className="side-panel" aria-label={title}>
      <div className="panel-top">
        <h2 className="panel-title">{title}</h2>
        {actions}
        <button className="panel-round" aria-label="关闭面板" onClick={onClose}><Icon name="close"/></button>
      </div>
      <div className="panel-scroll">{children}</div>
    </aside>
  );
}
