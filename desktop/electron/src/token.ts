// The read-only GitHub token that lets the client find and download releases of the private repository.
// It lives in a 0600 file in the updates directory, the same protection as the model keys in credentials.json.
// Nothing here logs, returns in an error or prefills it.
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const TOKEN_FILE = 'github-release-token';
const TEMP_SUFFIX = '.tmp';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export const EMPTY_TOKEN = '令牌不能为空';
export const WRITE_FAILED = '无法写入令牌文件，令牌没有保存';

const tokenPath = (updatesRoot: string): string => join(updatesRoot, TOKEN_FILE);

// Pasted tokens often carry a trailing newline; an all-blank paste is rejected.
function normalize(input: string): string {
  const trimmed = input.trim();
  if (trimmed === '') throw new Error(EMPTY_TOKEN);
  return trimmed;
}

// Written to a 0600 temp file and renamed, so neither a crash nor an old file's mode exposes the token.
function writeFile(path: string, updatesRoot: string, token: string): void {
  mkdirSync(updatesRoot, { recursive: true });
  chmodSync(updatesRoot, DIR_MODE);
  const temp = path + TEMP_SUFFIX;
  rmSync(temp, { force: true });
  const fd = openSync(temp, 'wx', FILE_MODE);
  try {
    // writeFileSync on a descriptor writes the whole token; writeSync may write only part of it.
    writeFileSync(fd, token);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}

function readFile(path: string): string | null {
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  try {
    // Best effort: a file loosened by hand is tightened again.
    chmodSync(path, FILE_MODE);
  } catch {
    // Reading already succeeded; the mode is only a safeguard.
  }
  const trimmed = contents.trim();
  return trimmed === '' ? null : trimmed;
}

export function tokenConfigured(updatesRoot: string): boolean {
  return readFile(tokenPath(updatesRoot)) !== null;
}

export function saveToken(updatesRoot: string, input: string): void {
  const token = normalize(input);
  try {
    writeFile(tokenPath(updatesRoot), updatesRoot, token);
  } catch {
    throw new Error(WRITE_FAILED);
  }
}

export function clearToken(updatesRoot: string): void {
  // A missing file already means "cleared"; any other failure leaves the status showing the token as set.
  try {
    rmSync(tokenPath(updatesRoot), { force: true });
  } catch {
    // Reported by tokenConfigured, which keeps answering true.
  }
}

export function loadToken(updatesRoot: string): string | null {
  return readFile(tokenPath(updatesRoot));
}
