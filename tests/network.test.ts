import { expect, test } from 'vitest';
import { parseSystemProxy } from '../src/models/network.js';
test('uses only enabled system proxies and leaves local callback traffic direct', () => {
  const parsed = parseSystemProxy('HTTPSProxy : 127.0.0.1\nHTTPSPort : 8234\nHTTPSEnable : 1\nHTTPProxy : ignored.example\nHTTPPort : 1\nHTTPEnable : 0');
  expect(parsed.HTTPS_PROXY).toBe('http://127.0.0.1:8234'); expect(parsed.HTTP_PROXY).toBeUndefined();
  expect(parsed.NO_PROXY).toContain('127.0.0.1');
  expect(parseSystemProxy('HTTPSEnable : 0')).not.toHaveProperty('HTTPS_PROXY');
});
