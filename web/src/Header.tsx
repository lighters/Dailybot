import type { BotDefinition } from '../../src/contracts/domain';
import { Avatar } from './ChatMessages';
import { Icon } from './icons';
import type { PanelSection } from './panel';

type HeaderProps = {
  bot?: BotDefinition;
  /** The open side panel section; none while the panel is closed. */
  section?: PanelSection;
  onOpenAssistant: () => void;
  onMenu: () => void;
};

/**
 * The chat header carries only the assistant's identity, like a contact's name at the top of a thread:
 * pressing it opens the assistant page. No other control lives here (Design.md 入口清单).
 */
export function Header({ bot, section, onOpenAssistant, onMenu }: HeaderProps) {
  return (
    <header className="chat-header">
      <button className="mobile-menu icon-button" aria-label="打开 Bot 列表" onClick={onMenu}>
        <Icon name="menu"/>
      </button>
      {bot && (
        <button className="bot-heading" aria-pressed={section === 'assistant'} onClick={onOpenAssistant}>
          <Avatar bot={bot}/>
          <span className="bot-heading-text">
            <strong>{bot.name}</strong>
            <small>{bot.purpose}</small>
          </span>
          <Icon name="chevron"/>
        </button>
      )}
    </header>
  );
}
