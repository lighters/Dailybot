import type { CSSProperties } from 'react';
export type IconName = Name;
type Name =
  | 'spark'
  | 'plus'
  | 'archive'
  | 'settings'
  | 'menu'
  | 'chevron'
  | 'history'
  | 'panel'
  | 'calendar'
  | 'check'
  | 'arrow'
  | 'close'
  | 'pen'
  | 'search'
  | 'bot'
  | 'user'
  | 'chip'
  | 'phone'
  | 'list'
  | 'contrast'
  | 'sun'
  | 'moon'
  | 'sliders'
  | 'bars'
  | 'download'
  | 'back'
  | 'computer'
  | 'copy'
  | 'undo';
const paths: Record<Name, string> = {
  spark: 'M8 5 5 19M16 5l-3 14',
  plus: 'M12 5v14M5 12h14',
  archive: 'M4 8h16v12H4zM3 4h18v4H3zM9 12h6',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4',
  menu: 'M4 6h16M4 12h16M4 18h16',
  chevron: 'm8 10 4 4 4-4',
  history: 'M4 10a8 8 0 1 1 1 8M4 4v6h6M12 8v5l3 2',
  panel: 'M4 4h16v16H4zM15 4v16',
  calendar: 'M4 6h16v14H4zM8 3v6M16 3v6M4 11h16',
  check: 'm5 12 4 4L19 6',
  arrow: 'M12 19V5m-6 6 6-6 6 6',
  close: 'm6 6 12 12M6 18 18 6',
  pen: 'm4 16 12-12 4 4L8 20H4zM13 7l4 4',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M16 16l5 5',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4.5 20a7.5 7.5 0 0 1 15 0',
  chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  phone: 'M7 3h10v18H7zM11 18h2',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M5 5l1.4 1.4M17.6 17.6 19 19M2 12h2M20 12h2M5 19l1.4-1.4M17.6 6.4 19 5',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6',
  bars: 'M5 20V11M12 20V5M19 20v-6',
  back: 'm15 6-6 6 6 6',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  computer: 'M3 5h18v11H3zM9 20h6M12 16v4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5',
  contrast: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 3v18',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  bot: 'M5 8h14v12H5zM12 4v4M9 12v2M15 12v2M9 17h6',
};
export function Icon({ name, style }: { name: Name; style?: CSSProperties }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'spark' ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      <path d={paths[name]} />
    </svg>
  );
}
