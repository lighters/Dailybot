import type { BotDefinition } from '../../src/contracts/domain';
import { Avatar } from './ChatMessages';
import { Icon } from './icons';
import { PANEL_SECTIONS, type PanelSection } from './panel';

type HeaderProps = {
  bot?: BotDefinition;
  /** The open side panel section; none while the panel is closed. */
  section?: PanelSection;
  onSelect: (section: PanelSection) => void;
  onMenu: () => void;
};

/**
 * The chat header: the assistant's identity on the left, and on the right one entry per side panel
 * section, taken from PANEL_SECTIONS so the header cannot grow an entry the panel does not have.
 */
export function Header({ bot, section, onSelect, onMenu }: HeaderProps) {
  return (
    <header className="chat-header">
      <button className="mobile-menu icon-button" aria-label="打开 Bot 列表" onClick={onMenu}>
        <Icon name="menu"/>
      </button>
      {bot && (
        <button className="bot-heading" aria-pressed={section === 'assistant'} onClick={() => onSelect('assistant')}>
          <Avatar bot={bot}/>
          <span className="bot-heading-text">
            <strong>{bot.name}</strong>
            <small>{bot.purpose}</small>
          </span>
        </button>
      )}
      <nav className="header-entries" aria-label="工作面板">
        {PANEL_SECTIONS.map(spec => (
          <button key={spec.id} className="header-entry" aria-pressed={section === spec.id} onClick={() => onSelect(spec.id)}>
            {spec.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
