// What the main window does with a URL it is asked to open: run a client action, stay on the host page, or leave
// the app. Only the host's own origin stays inside; the caller hands everything else to the system browser.
import { clientAction, type ClientAction } from './client-links';

export type Navigation = { kind: 'clientAction'; action: ClientAction } | { kind: 'inApp' } | { kind: 'external' };

/** `hostOrigin` is null until the host page is open; nothing counts as in-app before then. */
export function navigationDecision(url: string, hostOrigin: string | null): Navigation {
  const action = clientAction(url);
  if (action !== null) return { kind: 'clientAction', action };
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return { kind: 'external' };
  }
  return hostOrigin !== null && origin === hostOrigin ? { kind: 'inApp' } : { kind: 'external' };
}
