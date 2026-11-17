// Kept apart from SettingsDialog so the app can follow the hash without loading every settings section up front.
const SETTINGS_SECTION_IDS = [
  'general', 'appearance', 'notifications', 'models', 'connections', 'channels', 'appshots', 'computer',
  'search', 'memory', 'skills', 'permissions', 'usage', 'updates',
] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number];

const HASH_PREFIX = '#settings/';

export function settingsHash(id: SettingsSectionId): string {
  return `${HASH_PREFIX}${id}`;
}

/** The dialog follows the URL hash, so the Mac client's ⌘, can open it by changing the address. */
export function settingsSectionFromHash(hash: string): SettingsSectionId | undefined {
  if (!hash.startsWith(HASH_PREFIX)) return undefined;
  const id = hash.slice(HASH_PREFIX.length);
  return SETTINGS_SECTION_IDS.find(section => section === id);
}
