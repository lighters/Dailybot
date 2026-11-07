import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { shanghaiDayWindow } from '../models/budget-settings.js';
import type { FreeErrorType } from '../contracts/free-errors.js';


export interface GatewaySettings {
  perUserDaily: number;
  perUserConcurrency: number;
  globalDaily: number;
  globalMonthly: number;
  paused: boolean;
}

export const DEFAULT_GATEWAY_SETTINGS: Readonly<GatewaySettings> = {
  perUserDaily: 100,
  perUserConcurrency: 2,
  globalDaily: 2000,
  globalMonthly: 30000,
  paused: false,
};

const SHANGHAI_OFFSET_MS = 8 * 3600_000;
const TOKEN_PREFIX = 'dbf_';
const TOKEN_BYTES = 32;
const CODE_PREFIX = 'DB';
const CODE_GROUPS = 4;
const CODE_GROUP_LENGTH = 3;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const INVALID_SETTINGS = '设置无效';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, used_at TEXT
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS usage (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL,
  http_status INTEGER, input_tokens INTEGER, output_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS usage_user_time ON usage (user_id, created_at);
CREATE INDEX IF NOT EXISTS usage_time ON usage (created_at);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function newCode(): string {
  const letters = Array.from(randomBytes(CODE_GROUPS * CODE_GROUP_LENGTH), byte => BASE32_ALPHABET[byte % BASE32_ALPHABET.length]);
  const groups: string[] = [];
  for (let index = 0; index < CODE_GROUPS; index += 1) {
    groups.push(letters.slice(index * CODE_GROUP_LENGTH, (index + 1) * CODE_GROUP_LENGTH).join(''));
  }
  return [CODE_PREFIX, ...groups].join('-');
}

/** Codes are shown in upper case but people retype them by hand, so letter case and stray spaces must not matter. */
function normaliseCode(code: string): string {
  return code.trim().toUpperCase();
}

function shanghaiMonthWindow(now: number) {
  const local = new Date(now + SHANGHAI_OFFSET_MS);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - SHANGHAI_OFFSET_MS;
  const end = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - SHANGHAI_OFFSET_MS;
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

function validSettingValue(key: keyof GatewaySettings, value: unknown): boolean {
  if (key === 'paused') return typeof value === 'boolean';
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export class GatewayStore {
  private readonly db: DatabaseSync;

  constructor(
    path: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
    this.db.exec(SCHEMA);
  }

  /**
   * A pending row holds a concurrency slot; a crashed process can never settle it, so the gateway frees it on start.
   * Only the gateway process calls this: the admin CLI opens the same file while requests are in flight.
   */
  recoverInterrupted(): void {
    this.db.prepare("UPDATE usage SET status = 'interrupted' WHERE status = 'pending'").run();
  }

  close(): void {
    this.db.close();
  }

  createInvite(userName: string): { code: string } {
    const code = newCode();
    const userId = randomUUID();
    const created = this.now().toISOString();
    this.transaction(() => {
      this.db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').run(userId, userName, created);
      this.db
        .prepare('INSERT INTO invites (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(randomUUID(), userId, sha256(code), created);
    });
    return { code };
  }

  issueEnterpriseCode(userName: string): { code: string; deviceId: string } {
    const code = `dbe_${randomBytes(TOKEN_BYTES).toString('base64url')}`;
    const userId = randomUUID();
    const deviceId = randomUUID();
    const created = this.now().toISOString();
    return this.transaction(() => {
      this.db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').run(userId, userName, created);
      this.db.prepare('INSERT INTO devices (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(deviceId, userId, userName, sha256(code), created);
      return { code, deviceId };
    });
  }

  redeem(code: string, deviceName: string): { token: string; deviceId: string } | undefined {
    const token = TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString('base64url');
    const deviceId = randomUUID();
    const at = this.now().toISOString();
    return this.transaction(() => {
      const invite = this.db
        .prepare(
          `SELECT invites.id AS id, invites.user_id AS userId FROM invites JOIN users ON users.id = invites.user_id
           WHERE invites.code_hash = ? AND invites.used_at IS NULL AND users.revoked_at IS NULL`,
        )
        .get(sha256(normaliseCode(code))) as { id: string; userId: string } | undefined;
      if (!invite) return undefined;
      const claimed = this.db.prepare('UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL').run(at, invite.id);
      if (Number(claimed.changes) !== 1) return undefined;
      this.db
        .prepare('INSERT INTO devices (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(deviceId, invite.userId, deviceName, sha256(token), at);
      return { token, deviceId };
    });
  }

  authenticate(token: string): { userId: string; deviceId: string } | 'revoked' | undefined {
    const row = this.db
      .prepare(
        `SELECT devices.id AS deviceId, devices.user_id AS userId, devices.revoked_at AS deviceRevoked, users.revoked_at AS userRevoked
         FROM devices JOIN users ON users.id = devices.user_id WHERE devices.token_hash = ?`,
      )
      .get(sha256(token)) as { deviceId: string; userId: string; deviceRevoked: string | null; userRevoked: string | null } | undefined;
    if (!row) return undefined;
    if (row.deviceRevoked || row.userRevoked) return 'revoked';
    return { userId: row.userId, deviceId: row.deviceId };
  }

  reserve(userId: string): { callId: string } | FreeErrorType {
    return this.transaction(() => {
      const now = this.now();
      const settings = this.readSettings();
      const user = this.db.prepare('SELECT revoked_at AS revoked FROM users WHERE id = ?').get(userId) as
        | { revoked: string | null }
        | undefined;
      if (!user || user.revoked) return 'device_revoked';
      if (settings.paused) return 'service_paused';
      const day = shanghaiDayWindow(now.getTime());
      const month = shanghaiMonthWindow(now.getTime());
      if (this.countSince(day.start, day.end) >= settings.globalDaily) return 'global_quota_exhausted';
      if (this.countSince(month.start, month.end) >= settings.globalMonthly) return 'global_quota_exhausted';
      if (this.countSince(day.start, day.end, userId) >= settings.perUserDaily) return 'user_quota_exhausted';
      const pending = this.db.prepare("SELECT count(*) AS n FROM usage WHERE user_id = ? AND status = 'pending'").get(userId) as {
        n: number;
      };
      if (Number(pending.n) >= settings.perUserConcurrency) return 'concurrency_limited';
      const callId = randomUUID();
      this.db
        .prepare("INSERT INTO usage (id, user_id, created_at, status) VALUES (?, ?, ?, 'pending')")
        .run(callId, userId, now.toISOString());
      return { callId };
    });
  }

  settle(callId: string, result: { status: number; inputTokens?: number; outputTokens?: number }): void {
    this.db
      .prepare(
        `UPDATE usage SET status = 'settled', http_status = ?, input_tokens = ?, output_tokens = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(result.status, result.inputTokens ?? null, result.outputTokens ?? null, callId);
  }

  usageOf(userId: string): { used: number; limit: number; service: 'ok' | 'exhausted' | 'paused' } {
    const settings = this.readSettings();
    const now = this.now().getTime();
    const day = shanghaiDayWindow(now);
    const month = shanghaiMonthWindow(now);
    const used = this.countSince(day.start, day.end, userId);
    if (settings.paused) return { used, limit: settings.perUserDaily, service: 'paused' };
    const globalFull =
      this.countSince(day.start, day.end) >= settings.globalDaily || this.countSince(month.start, month.end) >= settings.globalMonthly;
    return { used, limit: settings.perUserDaily, service: globalFull ? 'exhausted' : 'ok' };
  }

  /** Returns whether the user exists, so an operator's mistyped id is never reported as revoked. */
  revokeUser(userId: string): boolean {
    return this.revoke('users', userId);
  }

  /** Returns whether the device exists, so an operator's mistyped id is never reported as revoked. */
  revokeDevice(deviceId: string): boolean {
    return this.revoke('devices', deviceId);
  }

  listUsers(): { userId: string; name: string; usedToday: number }[] {
    const day = shanghaiDayWindow(this.now().getTime());
    const rows = this.db.prepare('SELECT id, name FROM users ORDER BY created_at, id').all() as { id: string; name: string }[];
    return rows.map(row => ({ userId: row.id, name: row.name, usedToday: this.countSince(day.start, day.end, row.id) }));
  }

  readSettings(): GatewaySettings {
    const settings: GatewaySettings = { ...DEFAULT_GATEWAY_SETTINGS };
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    for (const row of rows) {
      if (!(row.key in settings)) continue;
      const key = row.key as keyof GatewaySettings;
      const value: unknown = JSON.parse(row.value);
      if (validSettingValue(key, value)) Object.assign(settings, { [key]: value });
    }
    return settings;
  }

  updateSettings(patch: Partial<GatewaySettings>): GatewaySettings {
    const entries = Object.entries(patch);
    for (const [key, value] of entries) {
      if (!(key in DEFAULT_GATEWAY_SETTINGS) || !validSettingValue(key as keyof GatewaySettings, value)) {
        throw new Error(INVALID_SETTINGS);
      }
    }
    this.transaction(() => {
      const write = this.db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      );
      for (const [key, value] of entries) write.run(key, JSON.stringify(value));
    });
    return this.readSettings();
  }

  private revoke(table: 'users' | 'devices', id: string): boolean {
    return this.transaction(() => {
      const exists = this.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) !== undefined;
      this.db.prepare(`UPDATE ${table} SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(this.now().toISOString(), id);
      return exists;
    });
  }

  private countSince(start: string, end: string, userId?: string): number {
    const window = 'SELECT count(*) AS n FROM usage WHERE created_at >= ? AND created_at < ?';
    const row = userId
      ? this.db.prepare(`${window} AND user_id = ?`).get(start, end, userId)
      : this.db.prepare(window).get(start, end);
    return Number((row as { n: number }).n);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
