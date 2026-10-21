/**
 * Avatar colours handed out to new bots in turn (design system「图标」: saturated, mid-light, white spark at 3:1 or
 * better). Bots keep the colour they were created with; web/src/avatar-color.ts draws the four tones used before
 * 2026-10-21 in this set so the rail reads as one family without rewriting bot records.
 */
export const BOT_COLORS = ['#ee6a1f', '#18a35a', '#8b5cf6', '#2f7df6', '#e8457f', '#0e9fb5'] as const;
