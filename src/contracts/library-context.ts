/** Which Library notes a new task carries. Shared so the composer preview matches what is sent. */
export const LIBRARY_MAX_NOTES = 100;
export const LIBRARY_CONTEXT_NOTES = 6;
export const LIBRARY_CONTEXT_CHARACTERS = 2000;
export const LIBRARY_FULL_MESSAGE = '每位助手最多保留 100 项资料，请先删除不再需要的资料';
/** Uploaded PDF / DOCX files: size of the file itself, text kept from it, and the preview shown in lists. */
export const LIBRARY_DOCUMENT_BYTES = 8 * 1024 * 1024;
export const LIBRARY_DOCUMENT_CHARACTERS = 60000;
export const LIBRARY_PREVIEW_CHARACTERS = 1200;
/** A typed or drafted note (not an uploaded document). */
export const LIBRARY_NOTE_CHARACTERS = 12000;
export const LIBRARY_TITLE_CHARACTERS = 120;
export const LIBRARY_NOTE_ID_CHARACTERS = 80;

// Notes are stored in creation order, so the newest are at the end.
export function contextNotes<T>(notes: readonly T[]): T[] {
  return notes.slice(-LIBRARY_CONTEXT_NOTES);
}

export const ATTACHMENT_MISSING = '附件不存在或已使用，请重新添加';
export const LIBRARY_SELECTION_MESSAGE = `一次最多选择 ${LIBRARY_CONTEXT_NOTES} 篇资料`;

/**
 * The notes a message carries: the newest by default, or exactly the chosen ones (unknown ids are ignored).
 * `room` is how many of the six places are left after this message's attachments; it only trims the default.
 */
export function selectContextNotes<T extends { id: string }>(
  notes: readonly T[], noteIds?: readonly string[], room = LIBRARY_CONTEXT_NOTES
): T[] {
  // slice(-0) is the whole list, so no room has to mean no notes explicitly.
  if (noteIds === undefined) return room > 0 ? contextNotes(notes).slice(-room) : [];
  const chosen = new Set(noteIds);
  const picked = notes.filter(note => chosen.has(note.id));
  if (picked.length > LIBRARY_CONTEXT_NOTES) throw new Error(LIBRARY_SELECTION_MESSAGE);
  return picked;
}
