import { expect, test } from 'vitest';
import { findSigningIdentity, signingIdentityHash } from '../scripts/release/signing.js';

const HASH = '0123456789ABCDEF0123456789ABCDEF01234567';

test('signingIdentityHash returns the hash of the Dailybot identity', () => {
  const output = [
    '  1) FEDCBA9876543210FEDCBA9876543210FEDCBA98 "Apple Development: someone@example.com (TEAM123456)"',
    `  2) ${HASH} "Dailybot Local Signing"`,
    '     2 valid identities found',
  ].join('\n');
  expect(signingIdentityHash(output)).toBe(HASH);
});

test('signingIdentityHash falls back to ad-hoc when the identity is missing', () => {
  expect(signingIdentityHash('     0 valid identities found')).toBeNull();
});

test('signingIdentityHash ignores identities flagged as untrusted or with a longer name', () => {
  const output = [
    `  1) ${HASH} "Dailybot Local Signing" (CSSMERR_TP_NOT_TRUSTED)`,
    `  2) ${HASH} "Dailybot Local Signing Old"`,
  ].join('\n');
  expect(signingIdentityHash(output)).toBeNull();
});

test('findSigningIdentity falls back to ad-hoc when listing identities fails', () => {
  const failing = (): string => {
    throw new Error('security exited with status 1');
  };
  expect(findSigningIdentity(failing)).toBeNull();
  expect(findSigningIdentity(() => `  1) ${HASH} "Dailybot Local Signing"`)).toBe(HASH);
});
