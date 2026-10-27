/**
 * What the side panel can show and the one control that opens each (Design.md 入口清单). The chat header
 * carries no tool buttons: the assistant's name opens its page, a group's name opens the group's page, and the
 * cross-assistant 成果, 待处理 and 目标 sit in the rail.
 */
export type PanelSection = 'assistant' | 'group' | 'results' | 'pending' | 'goals';

interface PanelSectionSpec {
  id: PanelSection;
  title: string;
  /** Whether the panel shows the title; the assistant page is headed by its own identity card instead. */
  titled: boolean;
  /** Selector of the control that opens it; tests/navigation.test.ts and e2e-ia.mjs check it exists once. */
  entry: string;
}

export const PANEL_SECTIONS: readonly PanelSectionSpec[] = [
  { id: 'assistant', title: '助手详情', titled: false, entry: '.bot-heading' },
  { id: 'group', title: '群聊详情', titled: false, entry: '.group-heading' },
  { id: 'results', title: '成果', titled: true, entry: '.rail-results' },
  { id: 'pending', title: '待处理', titled: true, entry: '.rail-pending' },
  { id: 'goals', title: '目标', titled: true, entry: '.rail-goals' },
];

export function panelSection(id: PanelSection): PanelSectionSpec {
  const spec = PANEL_SECTIONS.find(section => section.id === id);
  if (!spec) throw new Error(`未知的面板区块：${id}`);
  return spec;
}
