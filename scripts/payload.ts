export const NODE_RUNTIME_VERSION = '24.19.0';

export function nodeArchiveName(version: string): string {
  return `node-v${version}-darwin-arm64.tar.gz`;
}

export function expectedSha256(shasums: string, fileName: string): string {
  for (const line of shasums.split('\n')) {
    const [hash, name] = line.trim().split(/\s+/);
    if (name === fileName && hash) return hash;
  }
  throw new Error(`SHASUMS256.txt 中没有 ${fileName}`);
}
