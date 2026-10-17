import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface BuildInfo {
  commit: string;
  builtAt: string;
  dirty: boolean;
}

export const BUILD_INFO_FILE = 'build-info.json';

export function readBuildInfo(distDir: string): BuildInfo | null {
  try {
    const value: unknown = JSON.parse(readFileSync(join(distDir, BUILD_INFO_FILE), 'utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const { commit, builtAt, dirty } = value as Record<string, unknown>;
    if (typeof commit !== 'string' || typeof builtAt !== 'string' || typeof dirty !== 'boolean') return null;
    return { commit, builtAt, dirty };
  } catch {
    return null;
  }
}
