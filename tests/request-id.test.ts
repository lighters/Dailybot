import { afterEach, describe, expect, it, vi } from 'vitest';
import { newRequestId } from '../web/src/request-id';
import { editCreation, loadCreation, saveCreation } from '../web/src/create-intent';
const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
afterEach(() => vi.unstubAllGlobals());
describe('secure request identities on HTTP LAN', () => {
 it('uses secure random bytes when randomUUID is undefined and sets UUID v4/variant bits', () => {
  const bytes = vi.fn((array: Uint8Array) => { for (let i=0; i<array.length; i++) array[i]=i; return array; });
  const source = { randomUUID: undefined, getRandomValues: bytes } as unknown as Parameters<typeof newRequestId>[0];
  expect(newRequestId(source)).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f'); expect(bytes).toHaveBeenCalledOnce();
 });
 it('keeps the platform randomUUID path where available', () => {
  const source = { randomUUID: () => '00000000-0000-4000-8000-000000000001', getRandomValues: vi.fn() } as unknown as Parameters<typeof newRequestId>[0];
  expect(newRequestId(source)).toBe('00000000-0000-4000-8000-000000000001');
 });
 it('preserves submitted creation identity and creates a new identity only when intent changes on LAN', () => {
  vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto), randomUUID: undefined });
  const data = new Map<string,string>(); const storage = { getItem: (key:string) => data.get(key) ?? null, setItem: (key:string,value:string) => { data.set(key,value); }, removeItem: (key:string) => { data.delete(key); } };
  const original = editCreation(loadCreation(storage), 'name', '会议助手'); expect(original.requestId).toMatch(pattern);
  saveCreation(storage, { ...original, submitted: true });
  const resumed = loadCreation(storage); expect(resumed.requestId).toBe(original.requestId);
  expect(editCreation(resumed, 'name', '会议助手').requestId).toBe(original.requestId);
  expect(editCreation(resumed, 'name', '研究助手').requestId).not.toBe(original.requestId);
 });
});
