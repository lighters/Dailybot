import type { BotActivity, BotDefinition } from '../../src/contracts/domain';
import type { GroupListing } from '../../src/contracts/group-chat';
import { GroupMark, groupSubtitle } from './GroupMark';
import { Avatar } from './ChatMessages';
import { Icon } from './icons';
import type { PanelSection } from './panel';
import { presenceOf, presenceText, useNow } from './presence';
import { PresenceTip, usePresenceTip } from './PresenceTip';

type HeaderProps = {
  bot?: BotDefinition;
  /** A group conversation is headed by the group instead; its name opens 群聊详情. */
  group?: GroupListing;
  onOpenGroup?: () => void;
  /** The open side panel section; none while the panel is closed. */
  section?: PanelSection;
  /** What the assistant is doing now: the avatar ring and the hover sentence come from it. */
  activity?: BotActivity;
  /** Fixed in tests; otherwise the header ticks while the assistant works. */
  now?: Date;
  onOpenAssistant: () => void;
  onMenu: () => void;
};

const PRESENCE_DETAIL_ID = 'bot-heading-presence';

/**
 * The chat header carries only the assistant's identity, like a contact's name at the top of a thread:
 * pressing it opens the assistant page. No other control lives here (Design.md 入口清单). While the assistant
 * works, its avatar wears a ring and hovering the identity tells the step (Design.md 在场感).
 */
export function Header({ bot, group, section, activity, now: fixed, onOpenAssistant, onOpenGroup, onMenu }: HeaderProps) {
  const presence = presenceOf(activity);
  const now = useNow(Boolean(presence), fixed);
  const text = bot ? presenceText(bot.name, activity, now) : undefined;
  const tip = usePresenceTip<HTMLButtonElement>();
  return (
    <header className="chat-header">
      <button className="mobile-menu icon-button" data-focus-fallback="" aria-label="打开 Bot 列表" onClick={onMenu}>
        <Icon name="menu"/>
      </button>
      {group && (
        <button className="group-heading conversation-identity" aria-pressed={section === 'group'} onClick={onOpenGroup}>
          <GroupMark listing={group} busy={group.busy}/>
          <span className="bot-heading-text">
            <strong>{group.group.name}</strong>
            <small>{groupSubtitle(group)}</small>
          </span>
          <Icon name="forward"/>
        </button>
      )}
      {bot && !group && (
        <button
          className="bot-heading conversation-identity"
          aria-pressed={section === 'assistant'}
          aria-describedby={text ? PRESENCE_DETAIL_ID : undefined}
          onClick={onOpenAssistant}
          ref={tip.ref}
          {...tip.handlers}
        >
          <Avatar bot={bot} presence={presence}/>
          <span className="bot-heading-text">
            <strong>{bot.name}</strong>
            <small>{bot.purpose}</small>
          </span>
          <Icon name="forward"/>
        </button>
      )}
      {text && (
        <>
          {/* Only the step is live, so a screen reader hears each change once and never the ticking seconds. */}
          <span className="visually-hidden" role="status">{text.headline}</span>
          <span className="visually-hidden" id={PRESENCE_DETAIL_ID}>{text.detail}</span>
          {tip.anchor && <PresenceTip anchor={tip.anchor} side="below" headline={text.headline} detail={text.detail}/>}
        </>
      )}
    </header>
  );
}
