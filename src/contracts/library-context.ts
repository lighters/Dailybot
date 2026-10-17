/** Which Library notes a new task carries. Shared so the composer preview matches what is sent. */
export const LIBRARY_MAX_NOTES = 100;
export const LIBRARY_CONTEXT_NOTES = 6;
export const LIBRARY_CONTEXT_CHARACTERS = 2000;
export const LIBRARY_FULL_MESSAGE = '每位助手最多保留 100 项资料，请先删除不再需要的资料';

// Notes are stored in creation order, so the newest are at the end.
export function contextNotes<T>(notes: readonly T[]): T[] {
  return notes.slice(-LIBRARY_CONTEXT_NOTES);
}
