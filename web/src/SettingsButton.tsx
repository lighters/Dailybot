import { Button } from '@ui-sdk/react/button';
import type { ComponentProps } from 'react';

type SettingsButtonProps = ComponentProps<typeof Button> & { busy?: boolean };

export function SettingsButton({ busy, className, ...props }: SettingsButtonProps) {
  return (
    <Button
      {...props}
      disabled={busy || props.disabled}
      focusableWhenDisabled={busy || props.focusableWhenDisabled}
      aria-busy={busy || props['aria-busy']}
      className={state => `settings-button ${typeof className === 'function' ? className(state) : className ?? ''}`}
    />
  );
}
