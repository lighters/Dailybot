import {
  cloneElement, createContext, isValidElement, useContext, useEffect, useRef, useState,
  type ButtonHTMLAttributes, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { useFocusReturn } from './modal';
import { panelSection, type PanelSection } from './panel';

type SidePanelProps = {
  section: PanelSection;
  onClose: () => void;
  /** Identity edit belongs beside the name; other section actions stay before close. */
  actions?: ReactNode;
  /** Global notices stay visible outside the content's independent scroll. */
  notice?: ReactNode;
  children: ReactNode;
};

const IdentityActionsContext = createContext<ReactNode>(null);
const ReadNoticeContext = createContext<HTMLDivElement | null>(null);

/** A late initial read failure must leave the retry action in reach, even after scrolling. */
export function PanelReadNotice({ children }: { children: ReactNode }) {
  const slot = useContext(ReadNoticeContext);
  return slot ? createPortal(children, slot) : children;
}

/** The host owns the edit handler and disabled state; the identity owns its placement. */
export function PanelIdentityActions() {
  const action = useContext(IdentityActionsContext);
  if (!action) return null;
  const edit = isValidElement<ButtonHTMLAttributes<HTMLButtonElement>>(action) && action.type === 'button'
    ? cloneElement(action, { className: 'settings-button', children: '编辑' })
    : action;
  return <div className="panel-identity-actions">{edit}</div>;
}

/** One visible destination title and close; the content keeps its distinct entity identity. */
export function SidePanel({ section, onClose, actions, notice, children }: SidePanelProps) {
  const { title } = panelSection(section);
  const identity = section === 'assistant' || section === 'group';
  const panel = useRef<HTMLElement>(null);
  const [readNotice, setReadNotice] = useState<HTMLDivElement | null>(null);
  // Back to the entry it was opened with (or a link such as 去开启), else the assistant's name in the header.
  useFocusReturn('.bot-heading, .group-heading');
  useEffect(() => {
    // The keyboard follows the panel, unless something inside it (a form's first field) already has focus.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
  }, [section]);
  return (
    <aside ref={panel} tabIndex={-1} className="side-panel" aria-label={title}>
      <div className="panel-top">
        <h2 className="panel-title">{title}</h2>
        {!identity && actions}
        <button className="panel-round" aria-label="关闭面板" onClick={onClose}><Icon name="close"/></button>
      </div>
      {notice && <div className="panel-notice">{notice}</div>}
      {section === 'assistant' && <div className="panel-read-notice" ref={setReadNotice}/>}
      <div className="panel-scroll">
        <ReadNoticeContext.Provider value={readNotice}>
          <IdentityActionsContext.Provider value={identity ? actions : undefined}>{children}</IdentityActionsContext.Provider>
        </ReadNoticeContext.Provider>
      </div>
    </aside>
  );
}
