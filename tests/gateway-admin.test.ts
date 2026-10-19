import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/gateway/admin.js';
import { GatewayStore } from '../src/gateway/store.js';

const CODE_PATTERN = /DB(?:-[A-Z2-7]{3}){4}/;

describe('gateway admin cli', () => {
  let dir: string;
  let lines: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gateway-admin-'));
    lines = [];
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const run = (...argv: string[]) => runAdmin(argv, dir, line => lines.push(line));
  const withStore = <T>(work: (store: GatewayStore) => T): T => {
    const store = new GatewayStore(join(dir, 'gateway.sqlite'));
    try {
      return work(store);
    } finally {
      store.close();
    }
  };
  const issuedCode = () => lines.join('\n').match(CODE_PATTERN)?.[0] ?? '';

  it('invite prints a code that redeems', () => {
    expect(run('invite', 'Ann')).toBe(0);
    const code = issuedCode();
    expect(code).not.toBe('');
    const device = withStore(store => store.redeem(code, 'MacBook'));
    expect(device?.token).toMatch(/^dbf_/);
  });

  it('set rejects invalid values with exit code 1', () => {
    expect(run('set', 'perUserDaily', 'abc')).toBe(1);
    expect(run('set', 'perUserDaily', '-5')).toBe(1);
    expect(run('set', 'paused', 'true')).toBe(1);
    expect(run('set', 'nope', '1')).toBe(1);
    expect(withStore(store => store.readSettings().perUserDaily)).toBe(100);
    expect(run('set', 'perUserDaily', '7')).toBe(0);
    expect(withStore(store => store.readSettings().perUserDaily)).toBe(7);
  });

  it('pause makes reserve return service_paused', () => {
    expect(run('invite', 'Ann')).toBe(0);
    const userId = withStore(store => store.listUsers()[0]?.userId ?? '');
    expect(run('pause')).toBe(0);
    expect(withStore(store => store.reserve(userId))).toBe('service_paused');
    expect(run('resume')).toBe(0);
    expect(withStore(store => store.reserve(userId))).toMatchObject({ callId: expect.any(String) });
  });

  it('revoke-device makes the token revoked', () => {
    run('invite', 'Ann');
    const device = withStore(store => store.redeem(issuedCode(), 'MacBook'));
    expect(run('revoke-device', device?.deviceId ?? '')).toBe(0);
    expect(withStore(store => store.authenticate(device?.token ?? ''))).toBe('revoked');
  });

  it('revoke-user revokes the user and users lists names', () => {
    run('invite', 'Ann');
    const device = withStore(store => store.redeem(issuedCode(), 'MacBook'));
    const userId = withStore(store => store.listUsers()[0]?.userId ?? '');
    lines.length = 0;
    expect(run('users')).toBe(0);
    expect(lines.join('\n')).toContain('Ann');
    expect(run('revoke-user', userId)).toBe(0);
    expect(withStore(store => store.authenticate(device?.token ?? ''))).toBe('revoked');
  });

  it('settings prints current values and bad usage exits 1', () => {
    expect(run('settings')).toBe(0);
    expect(lines.join('\n')).toContain('perUserDaily');
    expect(run('bogus')).toBe(1);
    expect(run('invite')).toBe(1);
  });
});
