import { expect, test } from 'vitest';
import { servicePaths } from '../src/service/paths.js';
import { buildPlist, parsePlistConfig, type ServiceConfig } from '../src/service/plist.js';

function config(overrides: Partial<ServiceConfig> = {}): ServiceConfig {
  const paths = servicePaths('/Users/a');
  return {
    nodePath: '/opt/homebrew/bin/node',
    repoRoot: '/Users/a/Dev/Dailybot',
    dataDir: paths.dataDir,
    port: 4317,
    lan: false,
    stdoutLog: paths.stdoutLog,
    stderrLog: paths.stderrLog,
    ...overrides,
  };
}

function environmentKeys(xml: string): string[] {
  const block = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(xml)?.[1] ?? '';
  return [...block.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1] ?? '').sort();
}

test('enterprise gateway installation round-trips only the public service address', () => {
  const initial = config({ enterpriseGatewayUrl: 'https://enterprise.example.test' });
  const xml = buildPlist(initial);
  expect(xml).toContain('DAILYBOT_ENTERPRISE_GATEWAY_URL');
  expect(parsePlistConfig(xml)?.enterpriseGatewayUrl).toBe(initial.enterpriseGatewayUrl);
  expect(xml).not.toContain('API_KEY');
});

test('servicePaths places files under the given home', () => {
  const paths = servicePaths('/Users/a');
  expect(paths.dataDir).toBe('/Users/a/Library/Application Support/Dailybot');
  expect(paths.plist).toBe('/Users/a/Library/LaunchAgents/com.dailybot.host.plist');
  expect(paths.logDir).toBe('/Users/a/Library/Logs/Dailybot');
  expect(paths.stdoutLog).toBe('/Users/a/Library/Logs/Dailybot/host.log');
  expect(paths.stderrLog).toBe('/Users/a/Library/Logs/Dailybot/host.err.log');
});

test('an acceptance label gets its own definition file and Label', () => {
  const label = 'com.dailybot.host.acceptance';
  expect(servicePaths('/Users/a', label).plist).toBe(`/Users/a/Library/LaunchAgents/${label}.plist`);
  expect(buildPlist(config(), label)).toContain(`<key>Label</key>\n  <string>${label}</string>`);
  expect(buildPlist(config())).toContain('<key>Label</key>\n  <string>com.dailybot.host</string>');
});

test('plist matches snapshot for local-only install', () => {
  expect(buildPlist(config())).toMatchSnapshot();
});

test('lan install only changes DAILYBOT_BIND_HOST', () => {
  const local = buildPlist(config());
  const lan = buildPlist(config({ lan: true }));
  expect(local).toContain('<string>127.0.0.1</string>');
  expect(lan.replace('0.0.0.0', '127.0.0.1')).toBe(local);
  expect(parsePlistConfig(lan)?.lan).toBe(true);
});

test('plist contains no credential-like environment variables', () => {
  expect(environmentKeys(buildPlist(config()))).toEqual(['DAILYBOT_BIND_HOST', 'DAILYBOT_DATA_DIR', 'DAILYBOT_PORT']);
});

test('plist escapes xml and keeps paths with spaces intact', () => {
  const custom = config({ repoRoot: '/Users/a/我的 项目 & co' });
  const xml = buildPlist(custom);
  expect(xml).toContain('&amp;');
  expect(parsePlistConfig(xml)).toEqual(custom);
});

test('parsePlistConfig rejects unrelated xml', () => {
  expect(parsePlistConfig('<plist></plist>')).toBeUndefined();
});

test('writes the free gateway url only when configured', () => {
  expect(buildPlist(config())).not.toContain('DAILYBOT_FREE_GATEWAY_URL');
  const custom = config({ freeGatewayUrl: 'https://free.example.test/a?b=1&c=2' });
  const xml = buildPlist(custom);
  expect(environmentKeys(xml)).toContain('DAILYBOT_FREE_GATEWAY_URL');
  expect(xml).toContain('<string>https://free.example.test/a?b=1&amp;c=2</string>');
  expect(parsePlistConfig(xml)).toEqual(custom);
});
