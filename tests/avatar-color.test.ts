import { describe, expect, it } from 'vitest';
import { BOT_COLORS } from '../src/bots/colors.js';
import { templates } from '../src/bots/templates.js';
import { avatarColor } from '../web/src/avatar-color.js';

describe('avatar colours', () => {
  it('draws the four tones bots had before 2026-10-21 in the lively palette', () => {
    for (const legacy of ['#b07860', '#6a9c87', '#8874bf', '#688caa']) {
      const drawn = avatarColor(legacy);
      expect(drawn).not.toBe(legacy);
      expect(BOT_COLORS).toContain(drawn);
    }
  });

  it('passes any other stored colour through unchanged', () => {
    expect(avatarColor('#168a83')).toBe('#168a83');
    for (const color of BOT_COLORS) expect(avatarColor(color)).toBe(color);
  });

  it('gives templates colours from the same palette', () => {
    for (const template of templates) expect(BOT_COLORS).toContain(template.color);
  });
});
