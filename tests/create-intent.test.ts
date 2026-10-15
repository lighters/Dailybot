import { expect, test } from 'vitest';
import { loadCreation, saveCreation, clearCreation, editCreation } from '../web/src/create-intent.js';
test('creation identity and draft survive reload until success, editing starts a new intent', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const original = editCreation(loadCreation(storage), 'name', '小会');
  saveCreation(storage, { ...original, submitted: true });
  const reloaded = loadCreation(storage);
  expect(reloaded.requestId).toBe(original.requestId); expect(reloaded.name).toBe('小会'); expect(reloaded.submitted).toBe(true);
  expect(editCreation(reloaded, 'name', '小会').requestId).toBe(original.requestId);
  expect(editCreation(reloaded, 'name', '小研').requestId).not.toBe(original.requestId);
  clearCreation(storage); expect(loadCreation(storage).requestId).not.toBe(original.requestId);
});
