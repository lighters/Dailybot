import { existsSync, readFileSync, renameSync, statSync } from 'node:fs';

export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;

export function rotateLog(path: string, maxBytes: number = LOG_ROTATE_BYTES): boolean {
  if (!existsSync(path)) {
    return false;
  }
  if (statSync(path).size <= maxBytes) {
    return false;
  }
  renameSync(path, `${path}.1`);
  return true;
}

export function tailLines(path: string, lines: number): string[] {
  if (!existsSync(path)) {
    return [];
  }
  const all = readFileSync(path, 'utf8').split('\n');
  if (all.at(-1) === '') {
    all.pop();
  }
  return lines > 0 ? all.slice(-lines) : [];
}
