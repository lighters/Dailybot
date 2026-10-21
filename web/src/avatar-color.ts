// Bots created before 2026-10-21 keep their stored colour, one of four muted tones. They are drawn in the lively
// palette (src/bots/colors.ts) so the rail reads as one family without rewriting bot records; any other colour
// passes through unchanged.
const LEGACY_COLORS: Record<string, string> = {
  '#b07860': '#ee6a1f',
  '#6a9c87': '#18a35a',
  '#8874bf': '#8b5cf6',
  '#688caa': '#2f7df6',
};

export function avatarColor(color: string): string {
  return LEGACY_COLORS[color] ?? color;
}
