import { X509Certificate } from 'node:crypto';

export const SIGNING_IDENTITY_NAME = 'Dailybot Local Signing';
// Installed clients accept an update only when it is signed by the same certificate, so it must outlive the release.
export const SIGNING_CERT_MIN_VALID_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `listIdentities` runs `security find-identity`; if it fails, the identity counts as missing. */
export function findSigningIdentity(listIdentities: () => string): string | null {
  let output: string;
  try {
    output = listIdentities();
  } catch {
    return null;
  }
  return signingIdentityHash(output);
}

/**
 * Picks the code-signing certificate for the app from `security find-identity -v -p codesigning` output.
 * Returns its SHA-1 hash, which codesign accepts and which stays unambiguous should the name be reused;
 * null means the identity is missing or untrusted, and the release stops.
 */
export function signingIdentityHash(findIdentityOutput: string): string | null {
  for (const line of findIdentityOutput.split('\n')) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"\s*$/.exec(line);
    if (match?.[2] === SIGNING_IDENTITY_NAME) return match[1] ?? null;
  }
  return null;
}

/** The notAfter date of a PEM certificate; throws when the PEM cannot be parsed. */
export function certificateExpiry(pem: string): Date {
  const expiry = new Date(new X509Certificate(pem).validTo);
  if (Number.isNaN(expiry.getTime())) throw new Error('证书有效期无法解析');
  return expiry;
}

/** `readPem` runs `security find-certificate -p`; a missing or unparseable certificate yields null. */
export function findCertificateExpiry(readPem: () => string): Date | null {
  try {
    return certificateExpiry(readPem());
  } catch {
    return null;
  }
}

export function certificateExpiresSoon(expiry: Date, now: Date): boolean {
  return expiry.getTime() - now.getTime() < SIGNING_CERT_MIN_VALID_DAYS * DAY_MS;
}
