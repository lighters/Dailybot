import { Button } from '@ui-sdk/react/button';
import type { ComponentProps } from 'react';

export function SettingsButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      {...props}
      className={state => `settings-button ${typeof className === 'function' ? className(state) : className ?? ''}`}
    />
  );
}
