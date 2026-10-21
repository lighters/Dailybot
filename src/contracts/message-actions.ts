/** The fixed set a message can be reacted with (R1-11); the route schema, the service and the picker all read it. */
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '🎉', '🙏'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];
export function isReactionEmoji(value: string): value is ReactionEmoji {
  return (REACTION_EMOJIS as readonly string[]).includes(value);
}
/** Same cut as a history message: a quote older than the history window is still read whole. */
export const QUOTE_MAX_CHARACTERS = 4000;
/** What a chat listing carries of a quote; the bubble shows an excerpt, the task and the work record keep the whole text. */
export const QUOTE_LISTING_CHARACTERS = 200;
