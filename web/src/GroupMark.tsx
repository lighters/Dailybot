import type { GroupListing } from '../../src/contracts/group-chat';
import { avatarColor } from './avatar-color';

const TILES = 4;

/** A group's mark: the host and its members as a 2×2 of avatar colours, an empty tile filling a short group. */
export function GroupMark({ listing, size = 'small', busy = false }: { listing: GroupListing; size?: 'small' | 'big'; busy?: boolean }) {
  const colors = [listing.host, ...listing.members].slice(0, TILES).map(bot => avatarColor(bot.color));
  const tiles = [...colors, ...Array<string | undefined>(TILES - colors.length).fill(undefined)];
  return (
    <span className={['group-mark', size, busy ? 'working' : ''].filter(Boolean).join(' ')} aria-hidden="true">
      {tiles.map((color, index) => <i key={index} style={color ? { background: color } : undefined}/>)}
    </span>
  );
}

/** "Daily 主持 · 会议助手、研究助手": who hosts and who is in, the line under the group's name. */
export function groupSubtitle(listing: GroupListing): string {
  return `${listing.host.name} 主持 · ${listing.members.map(bot => bot.name).join('、')}`;
}
