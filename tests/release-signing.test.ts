import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  SIGNING_CERT_MIN_VALID_DAYS,
  certificateExpiresSoon,
  certificateExpiry,
  findCertificateExpiry,
  findSigningIdentity,
  signingIdentityHash,
} from '../scripts/release/signing.js';

const HASH = '0123456789ABCDEF0123456789ABCDEF01234567';
const DAY_MS = 24 * 60 * 60 * 1000;
// Throwaway self-signed public certificate (openssl req -x509 -subj "/CN=Dailybot Test"); no private key is stored.
// It is PEM text named .crt, because .gitignore excludes *.pem to keep key material out of the repository.
const TEST_PEM = readFileSync(new URL('./fixtures/release-signing-cert.crt', import.meta.url), 'utf8');
const TEST_PEM_EXPIRY = new Date('2036-10-18T13:53:12Z');
const TEST_PEM_HASH = '34A320B8DDE9CA07FE72CAD0B2CB32EE914766CA';
// A second throwaway public certificate with an earlier notAfter, standing in for a renewed or old certificate.
const RENEWAL_PEM = readFileSync(new URL('./fixtures/release-signing-cert-renewal.crt', import.meta.url), 'utf8');
const RENEWAL_PEM_EXPIRY = new Date('2027-11-25T14:02:45Z');
const RENEWAL_PEM_HASH = 'C5CF2AE4BBD191CA896A02794B2FEAB0EACF8152';

test('signingIdentityHash returns the hash of the Dailybot identity', () => {
  const output = [
    '  1) FEDCBA9876543210FEDCBA9876543210FEDCBA98 "Apple Development: someone@example.com (TEAM123456)"',
    `  2) ${HASH} "Dailybot Local Signing"`,
    '     2 valid identities found',
  ].join('\n');
  expect(signingIdentityHash(output)).toBe(HASH);
});

test('signingIdentityHash returns null when the identity is missing', () => {
  expect(signingIdentityHash('     0 valid identities found')).toBeNull();
});

test('signingIdentityHash ignores identities flagged as untrusted or with a longer name', () => {
  const output = [
    `  1) ${HASH} "Dailybot Local Signing" (CSSMERR_TP_NOT_TRUSTED)`,
    `  2) ${HASH} "Dailybot Local Signing Old"`,
  ].join('\n');
  expect(signingIdentityHash(output)).toBeNull();
});

test('findSigningIdentity returns null when listing identities fails', () => {
  const failing = (): string => {
    throw new Error('security exited with status 1');
  };
  expect(findSigningIdentity(failing)).toBeNull();
  expect(findSigningIdentity(() => `  1) ${HASH} "Dailybot Local Signing"`)).toBe(HASH);
});

test('certificateExpiry reads the notAfter date of a PEM certificate', () => {
  expect(certificateExpiry(TEST_PEM)).toEqual(TEST_PEM_EXPIRY);
});

test('findCertificateExpiry returns null when the certificate is missing or unparseable', () => {
  const missing = (): string => {
    throw new Error('security exited with status 44');
  };
  expect(findCertificateExpiry(TEST_PEM_HASH, missing)).toBeNull();
  expect(findCertificateExpiry(TEST_PEM_HASH, () => 'not a certificate')).toBeNull();
  expect(findCertificateExpiry(TEST_PEM_HASH, () => TEST_PEM)).toEqual(TEST_PEM_EXPIRY);
});

test('findCertificateExpiry reads the certificate whose fingerprint is the signing identity hash', () => {
  const both = (): string => `${RENEWAL_PEM}${TEST_PEM}`;
  expect(findCertificateExpiry(TEST_PEM_HASH, both)).toEqual(TEST_PEM_EXPIRY);
  expect(findCertificateExpiry(RENEWAL_PEM_HASH, both)).toEqual(RENEWAL_PEM_EXPIRY);
  expect(findCertificateExpiry(HASH, both)).toBeNull();
});

test('certificateExpiresSoon is true inside the 30-day margin and false beyond it', () => {
  const now = new Date('2026-10-21T04:00:00Z');
  expect(SIGNING_CERT_MIN_VALID_DAYS).toBe(30);
  expect(certificateExpiresSoon(new Date(now.getTime() + 29 * DAY_MS), now)).toBe(true);
  expect(certificateExpiresSoon(new Date(now.getTime() - DAY_MS), now)).toBe(true);
  expect(certificateExpiresSoon(new Date(now.getTime() + 31 * DAY_MS), now)).toBe(false);
});
