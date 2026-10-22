import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  const panel = useRef<HTMLElement>(null);
  // The control the user opened the panel with (its entry, or a link such as 去开启): read before the panel takes focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement));
  useEffect(() => {
    // The keyboard follows the panel, unless something inside it (a form's first field) already has focus.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
  }, [section]);
  useEffect(() => () => {
    // Only focus that fell to the page is given back; a message the user asked to open keeps it.
    if (document.activeElement && document.activeElement !== document.body) return;
    // On a phone the entry can sit in the closed drawer, moved off screen rather than hidden.
    const onScreen = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.right > 0 && box.left < window.innerWidth;
    };
    const target = opener instanceof HTMLElement && opener.isConnected && !opener.closest('[inert]') && onScreen(opener)
      ? opener
      : document.querySelector<HTMLElement>('.bot-heading, .group-heading');
    target?.focus({ preventScroll: true });
  }, [opener]);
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
