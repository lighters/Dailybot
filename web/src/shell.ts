/** The Mac client opens the host page with `?shell=desktop`; its title bar is hidden, so the page keeps the top band free. */
export function isDesktopShell(search: string): boolean {
  return new URLSearchParams(search).get('shell') === 'desktop';
}

const OPEN_PREFIX = '#open/';
// Bot ids are random UUIDs. Any site can link to the host with a hash, so nothing else may reach a request path.
const BOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The Mac client opens a chat from a clicked notification by setting `#open/<botId>`. */
export function botFromOpenHash(hash: string): string | undefined {
  if (!hash.startsWith(OPEN_PREFIX)) return undefined;
  const id = hash.slice(OPEN_PREFIX.length);
  return BOT_ID.test(id) ? id : undefined;
}

/** A link that opens this assistant's chat on this host; the Mac client's `?shell=` marker is left behind. */
export function botLink(location: Pick<Location, 'origin' | 'pathname'>, botId: string): string {
  return `${location.origin}${location.pathname}${OPEN_PREFIX}${botId}`;
}
