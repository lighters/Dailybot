import { newRequestId } from './request-id';
export interface CreationIntent { name: string; purpose: string; requestId: string; submitted: boolean }
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
const key = 'dailybot.creation';
export function loadCreation(storage: Storage): CreationIntent {
  try {
    const value = JSON.parse(storage.getItem(key) ?? 'null');
    if (value && typeof value.name === 'string' && typeof value.purpose === 'string' && typeof value.requestId === 'string') return value;
  } catch { /* Ignore a corrupt local draft, never a server result. */ }
  return { name: '', purpose: '', requestId: newRequestId(), submitted: false };
}
export function saveCreation(storage: Storage, intent: CreationIntent): void { storage.setItem(key, JSON.stringify(intent)); }
export function clearCreation(storage: Storage): void { storage.removeItem(key); }
export function editCreation(intent: CreationIntent, field: 'name' | 'purpose', value: string): CreationIntent {
  if (intent[field] === value) return intent;
  return { ...intent, [field]: value, requestId: newRequestId(), submitted: false };
}
