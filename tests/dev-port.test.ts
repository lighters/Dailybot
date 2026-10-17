import { expect, test } from 'vitest';
import { resolvePort } from '../src/app/port.js';
import { DEV_PORT, SERVICE_PORT } from '../src/service/paths.js';

test('development mode defaults to the development port', () => {
  expect(resolvePort(['node', 'server.ts', '--dev'], {})).toBe(DEV_PORT);
  expect(DEV_PORT).toBe(4318);
});

test('production mode defaults to the service port', () => {
  expect(resolvePort(['node', 'server.ts'], {})).toBe(SERVICE_PORT);
  expect(SERVICE_PORT).toBe(4317);
});

test('DAILYBOT_PORT overrides the default in both modes', () => {
  expect(resolvePort(['node', 'server.ts', '--dev'], { DAILYBOT_PORT: '5000' })).toBe(5000);
  expect(resolvePort(['node', 'server.ts'], { DAILYBOT_PORT: '5000' })).toBe(5000);
});

test('out-of-range or non-integer DAILYBOT_PORT is rejected', () => {
  for (const value of ['80', '70000', '4317.5', 'abc']) {
    expect(() => resolvePort(['node', 'server.ts'], { DAILYBOT_PORT: value })).toThrow('Invalid DAILYBOT_PORT');
  }
});
