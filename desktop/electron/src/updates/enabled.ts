// Only an app the updater installed may check, apply or settle updates. A development run, or a build outside an
// app bundle, would otherwise send the saved token to GitHub and read the installed app's update records.

export function updatesEnabled(isPackaged: boolean, bundle: string | null): bundle is string {
  return isPackaged && bundle !== null;
}
