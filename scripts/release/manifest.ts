const MANIFEST_PLATFORM = 'darwin-aarch64';

export interface ManifestInput {
  version: string;
  notes: string;
  pubDate: string;
  assetApiUrl: string;
  signature: string;
}

export function buildManifest(input: ManifestInput): string {
  const manifest = {
    version: input.version,
    notes: input.notes,
    pub_date: input.pubDate,
    platforms: { [MANIFEST_PLATFORM]: { url: input.assetApiUrl, signature: input.signature } },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
