import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './icons';
import { useFocusReturn } from './modal';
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
  const panel = useRef<HTMLElement>(null);
  // Back to the entry it was opened with (or a link such as 去开启), else the assistant's name in the header.
  useFocusReturn('.bot-heading, .group-heading');
  useEffect(() => {
    // The keyboard follows the panel, unless something inside it (a form's first field) already has focus.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
  }, [section]);
  return (
    <aside ref={panel} tabIndex={-1} className={titled ? 'side-panel' : 'side-panel untitled'} aria-label={title}>
      <div className="panel-top">
        {titled && <h2 className="panel-title">{title}</h2>}
        {actions}
        <button className="panel-round" aria-label="关闭面板" onClick={onClose}><Icon name="close"/></button>
      </div>
      <div className="panel-scroll">{children}</div>
    </aside>
  );
}
