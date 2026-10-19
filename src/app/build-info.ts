import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface BuildInfo {
  version: string;
  commit: string;
  builtAt: string;
  dirty: boolean;
}

export const DEV_VERSION = 'dev';
export const BUILD_INFO_FILE = 'build-info.json';

export function readBuildInfo(distDir: string): BuildInfo | null {
  try {
    const value: unknown = JSON.parse(readFileSync(join(distDir, BUILD_INFO_FILE), 'utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const { version, commit, builtAt, dirty } = value as Record<string, unknown>;
    if (typeof commit !== 'string' || typeof builtAt !== 'string' || typeof dirty !== 'boolean') return null;
    // Builds written before releases carried a version have no field.
    return { version: typeof version === 'string' ? version : DEV_VERSION, commit, builtAt, dirty };
  } catch {
    return null;
  }
}
