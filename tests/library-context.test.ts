import { describe, expect, it } from 'vitest';
import { contextNotes, LIBRARY_CONTEXT_NOTES } from '../src/contracts/library-context';

describe('library context selection', () => {
  it('sends the newest notes, up to the context limit', () => {
    const notes = Array.from({ length: 9 }, (_, i) => ({ id: `n${i}` }));
    expect(contextNotes(notes).map(n => n.id)).toEqual(['n3', 'n4', 'n5', 'n6', 'n7', 'n8']);
    expect(contextNotes(notes)).toHaveLength(LIBRARY_CONTEXT_NOTES);
    expect(contextNotes([])).toEqual([]);
  });
});
