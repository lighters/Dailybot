// Only an app the updater installed may check, apply or settle updates. A development run, or a build outside an
// app bundle, would otherwise send the saved token to GitHub and read the installed app's update records. A copy
// that must first be moved to Applications is left alone too: the update would replace the copy that disappears.
import { needsMove } from '../startup';

export function updatesEnabled(isPackaged: boolean, bundle: string | null, payloadRoot: string | null): bundle is string {
  return isPackaged && bundle !== null && !(payloadRoot !== null && needsMove(payloadRoot));
}
