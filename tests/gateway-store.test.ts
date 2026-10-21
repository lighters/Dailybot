import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GatewayStore } from '../src/gateway/store.js';

describe('gateway store', () => {
  let dir: string;
  let path: string;
  let clock: Date;
  let stores: GatewayStore[];
  const open = () => {
    const store = new GatewayStore(path, () => clock);
    stores.push(store);
    return store;
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gateway-store-'));
    path = join(dir, 'gateway.sqlite');
    clock = new Date('2026-10-20T04:00:00Z');
    stores = [];
  });
  afterEach(async () => {
    for (const store of stores) {
      try {
        store.close();
      } catch {
        // already closed by the test
      }
    }
    await rm(dir, { recursive: true, force: true });
  });

  function enroll(store: GatewayStore, name: string) {
    const { code } = store.createInvite(name);
    const device = store.redeem(code, `${name}-laptop`);
    if (!device) throw new Error('redeem failed');
    const auth = store.authenticate(device.token);
    if (!auth || auth === 'revoked') throw new Error('authenticate failed');
    return { code, ...device, userId: auth.userId };
  }

  function use(store: GatewayStore, userId: string, status = 200) {
    const reserved = store.reserve(userId);
    if (typeof reserved === 'string') return reserved;
    store.settle(reserved.callId, { status });
    return 'ok';
  }

  it('redeemed invite yields a token that authenticates', () => {
    const store = open();
    const { code } = store.createInvite('Ann');
    expect(code).toMatch(/^DB-[A-Z2-7]{3}-[A-Z2-7]{3}-[A-Z2-7]{3}-[A-Z2-7]{3}$/);
    const device = store.redeem(code, 'MacBook');
    expect(device?.token.startsWith('dbf_')).toBe(true);
    const auth = store.authenticate(device?.token ?? '');
    expect(auth).toEqual({ userId: expect.any(String), deviceId: device?.deviceId });
    expect(store.listUsers()).toEqual([{ userId: expect.any(String), name: 'Ann', usedToday: 0 }]);
    expect(store.redeem(code, 'again')).toBeUndefined();
    expect(store.authenticate('dbf_unknown')).toBeUndefined();
  });

  it('redeems an invite code typed in lower case with surrounding spaces', () => {
    const store = open();
    const { code } = store.createInvite('Ann');
    const device = store.redeem(`  ${code.toLowerCase()} `, 'MacBook');
    expect(device?.token).toMatch(/^dbf_/);
    expect(store.redeem(code, 'again')).toBeUndefined();
  });

  it('redeem is single-use under concurrent calls', async () => {
    const store = open();
    const { code } = store.createInvite('Ann');
    const results = await Promise.all([
      Promise.resolve().then(() => store.redeem(code, 'a')),
      Promise.resolve().then(() => store.redeem(code, 'b')),
    ]);
    expect(results.filter(result => result !== undefined)).toHaveLength(1);
  });

  it('stores only hashes', async () => {
    const store = open();
    const { code, token } = enroll(store, 'Ann');
    store.close();
    const bytes = (await readFile(path)).toString('latin1');
    expect(bytes).not.toContain(token);
    expect(bytes).not.toContain(code);
  });

  it('revoked device authenticates as revoked', () => {
    const store = open();
    const { token, deviceId } = enroll(store, 'Ann');
    store.revokeDevice(deviceId);
    expect(store.authenticate(token)).toBe('revoked');
  });

  it('revoke reports whether the user or device exists, including one already revoked', () => {
    const store = open();
    const { userId, deviceId } = enroll(store, 'Ann');
    expect(store.revokeDevice(deviceId)).toBe(true);
    expect(store.revokeDevice(deviceId)).toBe(true);
    expect(store.revokeDevice('no-such-device')).toBe(false);
    expect(store.revokeUser(userId)).toBe(true);
    expect(store.revokeUser(userId)).toBe(true);
    expect(store.revokeUser('no-such-user')).toBe(false);
  });

  it('revoked user devices authenticate as revoked and their pending invites cannot be redeemed', () => {
    const store = open();
    const ann = enroll(store, 'Ann');
    const pending = store.createInvite('Bob');
    const bob = store.listUsers().find(user => user.name === 'Bob');
    if (!bob) throw new Error('missing Bob');
    store.revokeUser(ann.userId);
    store.revokeUser(bob.userId);
    expect(store.authenticate(ann.token)).toBe('revoked');
    expect(store.redeem(pending.code, 'x')).toBeUndefined();
  });

  it('reserve counts failures and refuses the 101st request', () => {
    const store = open();
    store.updateSettings({ globalDaily: 1000 });
    const { userId } = enroll(store, 'Ann');
    for (let index = 0; index < 100; index += 1) expect(use(store, userId, 500)).toBe('ok');
    expect(store.reserve(userId)).toBe('user_quota_exhausted');
    expect(store.usageOf(userId)).toEqual({ used: 100, limit: 100, service: 'ok' });
  });

  it('concurrency limit is per user', () => {
    const store = open();
    const ann = enroll(store, 'Ann');
    const bob = enroll(store, 'Bob');
    const first = store.reserve(ann.userId);
    expect(first).toEqual({ callId: expect.any(String) });
    expect(store.reserve(ann.userId)).toEqual({ callId: expect.any(String) });
    expect(store.reserve(ann.userId)).toBe('concurrency_limited');
    expect(store.reserve(bob.userId)).toEqual({ callId: expect.any(String) });
    if (typeof first === 'string') throw new Error('unexpected');
    store.settle(first.callId, { status: 200, inputTokens: 3, outputTokens: 4 });
    store.settle(first.callId, { status: 200 });
    expect(store.reserve(ann.userId)).toEqual({ callId: expect.any(String) });
    expect(store.reserve(ann.userId)).toBe('concurrency_limited');
  });

  it('quota resets at Shanghai midnight, not UTC midnight', () => {
    const store = open();
    store.updateSettings({ perUserDaily: 1 });
    const { userId } = enroll(store, 'Ann');
    clock = new Date('2026-10-20T15:59:00Z');
    expect(use(store, userId)).toBe('ok');
    expect(store.reserve(userId)).toBe('user_quota_exhausted');
    clock = new Date('2026-10-20T00:00:00Z');
    expect(store.reserve(userId)).toBe('user_quota_exhausted');
    clock = new Date('2026-10-20T16:00:00Z');
    expect(store.usageOf(userId).used).toBe(0);
    expect(use(store, userId)).toBe('ok');
  });

  it('paused and global caps are checked before the user quota', () => {
    const store = open();
    const ann = enroll(store, 'Ann');
    const bob = enroll(store, 'Bob');
    store.updateSettings({ paused: true });
    expect(store.reserve(ann.userId)).toBe('service_paused');
    expect(store.usageOf(ann.userId).service).toBe('paused');
    store.updateSettings({ paused: false, globalDaily: 1 });
    expect(use(store, ann.userId)).toBe('ok');
    expect(store.reserve(bob.userId)).toBe('global_quota_exhausted');
    expect(store.usageOf(bob.userId).service).toBe('exhausted');
  });

  it('global monthly cap spans Shanghai days and resets on the first of the Shanghai month', () => {
    const store = open();
    store.updateSettings({ globalMonthly: 2 });
    const { userId } = enroll(store, 'Ann');
    clock = new Date('2026-10-30T04:00:00Z');
    expect(use(store, userId)).toBe('ok');
    clock = new Date('2026-10-31T04:00:00Z');
    expect(use(store, userId)).toBe('ok');
    expect(store.reserve(userId)).toBe('global_quota_exhausted');
    clock = new Date('2026-10-31T16:00:00Z');
    expect(use(store, userId)).toBe('ok');
  });

  it('restart clears pending reservations', () => {
    const first = open();
    const { userId } = enroll(first, 'Ann');
    expect(first.reserve(userId)).toEqual({ callId: expect.any(String) });
    expect(first.reserve(userId)).toEqual({ callId: expect.any(String) });
    first.close();
    const second = open();
    second.recoverInterrupted();
    expect(second.reserve(userId)).toEqual({ callId: expect.any(String) });
    expect(second.reserve(userId)).toEqual({ callId: expect.any(String) });
    expect(second.usageOf(userId).used).toBe(4);
  });

  it('settings default, update and reject invalid values', () => {
    const store = open();
    expect(store.readSettings()).toEqual({
      perUserDaily: 100,
      perUserConcurrency: 2,
      globalDaily: 2000,
      globalMonthly: 30000,
      paused: false,
    });
    expect(store.updateSettings({ perUserDaily: 5 }).perUserDaily).toBe(5);
    expect(() => store.updateSettings({ perUserDaily: -1 })).toThrow('设置无效');
    expect(() => store.updateSettings({ globalDaily: 1.5 })).toThrow('设置无效');
    expect(store.readSettings().perUserDaily).toBe(5);
  });
});
