/** The Mac client opens the host page with `?shell=desktop`; its title bar is hidden, so the page keeps the top band free. */
const OPEN_PREFIX = '#open/';

/** The Mac client opens a chat from a clicked notification by setting `#open/<botId>`. */
export function botFromOpenHash(hash: string): string | undefined {
  if (!hash.startsWith(OPEN_PREFIX)) return undefined;
  return decodeURIComponent(hash.slice(OPEN_PREFIX.length)) || undefined;
}

export function isDesktopShell(search: string): boolean {
  return new URLSearchParams(search).get('shell') === 'desktop';
}
