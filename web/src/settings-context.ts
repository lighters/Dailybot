import { createContext, useContext } from 'react';
import type { AppSource } from '../../src/contracts/app-source';
import type { WorkLink } from '../../src/contracts/work-link';
import type { ModelAvailability } from './api';
import type { WorkTask } from './work-setup';
import type { AppearancePreferences, Theme } from './theme';
import type { ThemePalette } from './theme-palettes';

export interface MarketAssistant {
  botId: string;
  name: string;
  hasDraft: boolean;
  link?: WorkLink;
  repair?: AppSource;
  requestedDomain?: WorkLink['domain'];
  task?: WorkTask;
  onPrepare: (prompt: string, source?: AppSource, mode?: 'append') => void;
}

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
  marketAssistant?: MarketAssistant;
  marketApp?: string;
  marketFromChat?: boolean;
};

export const SettingsContext = createContext<SettingsHooks | null>(null);

export function useSettingsHooks(): SettingsHooks {
  const hooks = useContext(SettingsContext);
  if (!hooks) throw new Error('Settings sections render inside SettingsContext');
  return hooks;
}
