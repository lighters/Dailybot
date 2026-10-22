import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearToken,
  EMPTY_TOKEN,
  loadToken,
  saveToken,
  tokenConfigured,
  WRITE_FAILED,
} from '../desktop/electron/src/token';

const TOKEN_FILE = 'github-release-token';

let base: string;
let root: string;

const mode = (path: string) => statSync(path).mode & 0o777;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dailybot-token-'));
  root = join(base, 'Dailybot Updates');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('update token file', () => {
  it('saves a trimmed token in a private file, leaves no temp file and loads it back', () => {
    saveToken(root, '  ghp_example\n');
    const path = join(root, TOKEN_FILE);
    expect(readFileSync(path, 'utf8')).toBe('ghp_example');
    expect(mode(path)).toBe(0o600);
    expect(mode(root)).toBe(0o700);
    expect(readdirSync(root)).toEqual([TOKEN_FILE]);
    expect(loadToken(root)).toBe('ghp_example');
    expect(tokenConfigured(root)).toBe(true);
  });

  it('keeps the file private when a loosened file is replaced', () => {
    saveToken(root, 'ghp_first');
    const path = join(root, TOKEN_FILE);
    chmodSync(path, 0o644);
    saveToken(root, 'ghp_second');
    expect(readFileSync(path, 'utf8')).toBe('ghp_second');
    expect(mode(path)).toBe(0o600);
  });

  it('rejects blank input with the fixed message and does not touch the file', () => {
    expect(() => saveToken(root, ' \n\t')).toThrow(EMPTY_TOKEN);
    expect(existsSync(join(root, TOKEN_FILE))).toBe(false);
    saveToken(root, 'ghp_kept');
    expect(() => saveToken(root, '  ')).toThrow(EMPTY_TOKEN);
    expect(loadToken(root)).toBe('ghp_kept');
  });

  it('reports a missing or blank file as not set', () => {
    expect(tokenConfigured(root)).toBe(false);
    expect(loadToken(root)).toBeNull();
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, TOKEN_FILE), ' \n');
    expect(tokenConfigured(root)).toBe(false);
    expect(loadToken(root)).toBeNull();
  });

  it('reports an unreadable token path as not set instead of throwing', () => {
    mkdirSync(join(root, TOKEN_FILE), { recursive: true });
    expect(loadToken(root)).toBeNull();
    expect(tokenConfigured(root)).toBe(false);
  });

  it('tightens loose modes, removes a stale temp file on save and tightens a loosened file on read', () => {
    mkdirSync(root, { recursive: true });
    chmodSync(root, 0o755);
    const stale = join(root, `${TOKEN_FILE}.tmp`);
    writeFileSync(stale, 'old', { mode: 0o644 });
    saveToken(root, 'ghp_example');
    const path = join(root, TOKEN_FILE);
    expect(mode(root)).toBe(0o700);
    expect(mode(path)).toBe(0o600);
    expect(existsSync(stale)).toBe(false);
    chmodSync(path, 0o644);
    expect(loadToken(root)).toBe('ghp_example');
    expect(mode(path)).toBe(0o600);
  });

  it('fails with the fixed message, without the path or the token, when the file cannot be written', () => {
    writeFileSync(root, 'not a directory');
    let message = '';
    try {
      saveToken(root, 'ghp_secret_value');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe(WRITE_FAILED);
    expect(message).not.toContain('ghp_secret_value');
    expect(message).not.toContain(base);
  });

  it('clears the file, and clearing again is harmless', () => {
    saveToken(root, 'ghp_example');
    clearToken(root);
    expect(existsSync(join(root, TOKEN_FILE))).toBe(false);
    expect(tokenConfigured(root)).toBe(false);
    expect(() => clearToken(root)).not.toThrow();
  });
});
