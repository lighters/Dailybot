/** Which Library notes a new task carries. Shared so the composer preview matches what is sent. */
export const LIBRARY_NOTES_SCANNED = 100;
export const LIBRARY_CONTEXT_NOTES = 6;
export const LIBRARY_CONTEXT_CHARACTERS = 2000;

export function contextNotes<T>(notes: readonly T[]): T[] {
  return notes.slice(0, LIBRARY_NOTES_SCANNED).slice(-LIBRARY_CONTEXT_NOTES);
}
