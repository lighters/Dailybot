import { createContext, useContext } from 'react';
import type { ModelAvailability } from './api';
import type { AppearancePreferences, Theme } from './theme';
import type { ThemePalette } from './theme-palettes';

/** App state the Settings sections change; sections take no props so other branches can add sections the same way. */
export type SettingsHooks = {
  theme: Theme;
  onTheme: (theme: Theme) => boolean;
  appearance: AppearancePreferences;
  onAppearance: (appearance: AppearancePreferences) => boolean;
  onPreview: (palette: ThemePalette | undefined) => void;
  showAll: boolean;
  onToggleShowAll: () => void;
  onModelsChanged: (connected?: boolean) => void;
  modelAvailability?: ModelAvailability;
  modelReturnNotice?: string;
};

export const SettingsContext = createContext<SettingsHooks | null>(null);

export function useSettingsHooks(): SettingsHooks {
  const hooks = useContext(SettingsContext);
  if (!hooks) throw new Error('Settings sections render inside SettingsContext');
  return hooks;
}
