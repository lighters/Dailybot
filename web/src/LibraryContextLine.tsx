import { LIBRARY_CONTEXT_CHARACTERS } from '../../src/contracts/library-context';

export type ContextNote = { id: string; title: string; content: string; revision?: number; document?: { characters: number } };

export function LibraryContextLine({ notes, loading = false }: { notes: ContextNote[]; loading?: boolean }) {
  if (loading) return <p className="library-context-line">正在读取这个助手的资料…</p>;
  if (notes.length === 0) return null;
  const cut = notes.some(note => (note.document?.characters ?? note.content.length) > LIBRARY_CONTEXT_CHARACTERS);
  return (
    <p className="library-context-line">
      下次发送会附带 {notes.length} 篇资料：
      {notes.map(note => `${note.title} v${note.revision ?? 1}`).join('、')}
      {cut && <span>（超过 {LIBRARY_CONTEXT_CHARACTERS.toLocaleString('en-US')} 字的部分不会发送）</span>}
    </p>
  );
}
