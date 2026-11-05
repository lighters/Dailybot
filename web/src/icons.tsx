import type { CSSProperties } from 'react';
export type IconName = Name;
type Name =
  | 'sun'
  | 'inbox'
  | 'forward'
  | 'file'
  | 'clock'
  | 'spark'
  | 'plus'
  | 'archive'
  | 'pin'
  | 'hide'
  | 'menu'
  | 'chevron'
  | 'panel'
  | 'calendar'
  | 'check'
  | 'arrow'
  | 'close'
  | 'pen'
  | 'search'
  | 'bot'
  | 'user'
  | 'users'
  | 'chip'
  | 'phone'
  | 'list'
  | 'sliders'
  | 'bars'
  | 'download'
  | 'back'
  | 'computer'
  | 'copy'
  | 'undo'
  | 'bell'
  | 'link'
  | 'smile'
  | 'more'
  | 'ban'
  | 'shield'
  | 'target';
const paths: Record<Name, string> = {
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5',
  inbox: 'm6 3-3 12v6h18v-6L18 3zM3 15h5l2 3h4l2-3h5',
  forward: 'm9 5 7 7-7 7',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2',
  spark: 'm9 5-5 14M19 5l-5 14',
  smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M9 10h.01M15 10h.01M8.5 14.5a4.5 4.5 0 0 0 7 0',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  ban: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M6.3 6.3l11.4 11.4',
  plus: 'M12 5v14M5 12h14',
  archive: 'M4 8h16v12H4zM3 4h18v4H3zM9 12h6',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  hide: 'M3 3l18 18M10.6 6.1A9 9 0 0 1 12 6c5 0 9 6 9 6a15 15 0 0 1-3 3.4'
    + 'M6.6 6.6C4.3 8.1 3 12 3 12s4 6 9 6a8 8 0 0 0 4-1M9.9 9.9a3 3 0 0 0 4.2 4.2',
  menu: 'M4 6h16M4 12h16M4 18h16',
  chevron: 'm8 10 4 4 4-4',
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
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6',
  bars: 'M5 20V11M12 20V5M19 20v-6',
  back: 'm15 6-6 6 6 6',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  computer: 'M3 5h18v11H3zM9 20h6M12 16v4',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  bot: 'M5 8h14v12H5zM12 4v4M9 12v2M15 12v2M9 17h6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  users: 'M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M3 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 6M18 14.5a5 5 0 0 1 3 4.5',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4',
  target: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
};
export function Icon({ name, style }: { name: Name; style?: CSSProperties }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'spark' || name === 'more' ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      <path d={paths[name]} />
    </svg>
  );
}
