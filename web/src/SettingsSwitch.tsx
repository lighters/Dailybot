import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import type { ComponentProps } from 'react';

export function SettingsSwitch(props: Omit<ComponentProps<typeof Switch>, 'children' | 'className'>) {
  return <Switch {...props} className="settings-switch"><SwitchThumb /></Switch>;
}
