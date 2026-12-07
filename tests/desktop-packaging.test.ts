import { existsSync, readFileSync } from 'node:fs';
import { Packager } from 'electron-builder';
import { expect, test } from 'vitest';
import { RELEASE_NAME, RELEASE_OWNER } from '../src/contracts/release';

// Without mac.icon electron-builder silently ships Electron's default icon (seen in v0.20261022.1).
test('the mac build names the Dailybot icon and the file exists', () => {
  const config = readFileSync('desktop/electron-builder.yml', 'utf8');
  const mac = config.slice(config.indexOf('\nmac:'));
  const icon = /^ {2}icon: (\S+)$/m.exec(mac)?.[1];
  expect(icon).toBe('electron/icons/icon.icns');
  expect(existsSync(`desktop/${icon}`)).toBe(true);
});

test('the packaged update channel is public and production packaging still requires a certificate', () => {
  const config = readFileSync('desktop/electron-builder.yml', 'utf8');
  expect(config).toContain('forceCodeSigning: true');
  expect(config).toContain('identity: Dailybot Local Signing');
  const publish = config.slice(config.indexOf('\npublish:'));
  expect(publish).toContain(`owner: ${RELEASE_OWNER}`);
  expect(publish).toContain(`repo: ${RELEASE_NAME}`);
  expect(publish).toContain('private: false');
});

test('the release config disables Node launch overrides and requires the integrity-checked ASAR', async () => {
  const packager = new Packager({ projectDir: 'desktop' });
  await packager.validateConfig();
  expect(packager.config.electronFuses).toMatchObject({
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  });
});
