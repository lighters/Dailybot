/** The Mac client opens the host page with `?shell=desktop`; its title bar is hidden, so the page keeps the top band free. */
export function isDesktopShell(search: string): boolean {
  return new URLSearchParams(search).get('shell') === 'desktop';
}
