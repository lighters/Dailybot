import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// Without mac.icon electron-builder silently ships Electron's default icon (seen in v0.20261022.1).
test('the mac build names the Dailybot icon and the file exists', () => {
  const config = readFileSync('desktop/electron-builder.yml', 'utf8');
  const mac = config.slice(config.indexOf('\nmac:'));
  const icon = /^ {2}icon: (\S+)$/m.exec(mac)?.[1];
  expect(icon).toBe('electron/icons/icon.icns');
  expect(existsSync(`desktop/${icon}`)).toBe(true);
});
