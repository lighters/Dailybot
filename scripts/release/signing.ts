export const SIGNING_IDENTITY_NAME = 'Dailybot Local Signing';

/** `listIdentities` runs `security find-identity`; if it fails, the release falls back to ad-hoc signing. */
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
 * null means the identity is missing or untrusted and the build falls back to ad-hoc signing.
 */
export function signingIdentityHash(findIdentityOutput: string): string | null {
  for (const line of findIdentityOutput.split('\n')) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"\s*$/.exec(line);
    if (match?.[2] === SIGNING_IDENTITY_NAME) return match[1] ?? null;
  }
  return null;
}
