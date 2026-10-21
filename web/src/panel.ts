/**
 * The side panel's sections and their header entries: one list, so an entry can never open a
 * destination that is not listed here, and a destination can never have two unlisted entries.
 * Design.md keeps the matching 入口清单; tests/navigation.test.ts checks this list against it.
 */
export type PanelSection = 'results' | 'plans' | 'library' | 'assistant';

export interface PanelSectionSpec {
  id: PanelSection;
  /** The header entry text; also what the panel title says, so an entry never opens something named differently. */
  label: string;
  /** The panel's heading; contains the label. */
  title: string;
  /** Whether the content belongs to the current assistant or spans all of them. */
  scope: 'assistant' | 'all';
}

export const PANEL_SECTIONS: readonly PanelSectionSpec[] = [
  { id: 'results', label: '成果', title: '成果', scope: 'all' },
  { id: 'plans', label: '计划', title: '计划', scope: 'assistant' },
  { id: 'library', label: '资料', title: '资料', scope: 'assistant' },
  { id: 'assistant', label: '详情', title: '助手详情', scope: 'assistant' },
];

/** Declared second ways into a section; anything else that opens a section is a duplicate entry. */
export const SECONDARY_ENTRIES: readonly { section: PanelSection; control: string; why: string }[] = [
  { section: 'assistant', control: '.bot-heading', why: '顶栏的助手名称本身就是这个助手的身份，点它看详情是自然的' },
];

export function panelSection(id: PanelSection): PanelSectionSpec {
  const spec = PANEL_SECTIONS.find(section => section.id === id);
  if (!spec) throw new Error(`Unknown panel section ${id}`);
  return spec;
}
