import { LIBRARY_CONTEXT_CHARACTERS } from '../../src/contracts/library-context';

export type ContextNote = { id: string; title: string; content: string; revision?: number; document?: { characters: number } };

type LibraryContextLineProps = {
  notes: ContextNote[];
  loading?: boolean;
  /** How many notes the Bot has in all; with some but none chosen the line says so instead of disappearing. */
  total?: number;
  chooserOpen?: boolean;
  onAdjust?: () => void;
};

export function LibraryContextLine(props: LibraryContextLineProps) {
  const { notes, loading = false, total = notes.length, chooserOpen = false, onAdjust } = props;
  if (loading) return <p className="library-context-line">正在读取这个助手的资料…</p>;
  if (total === 0) return null;
  const adjust = onAdjust && (
    <button type="button" className="library-context-adjust" aria-expanded={chooserOpen} onClick={onAdjust}>调整</button>
  );
  if (notes.length === 0) return <p className="library-context-line">这次不附带资料。{adjust}</p>;
  const cut = notes.some(note => (note.document?.characters ?? note.content.length) > LIBRARY_CONTEXT_CHARACTERS);
  return (
    <p className="library-context-line">
      下次发送会附带 {notes.length} 篇资料：
      {notes.map(note => `${note.title} v${note.revision ?? 1}`).join('、')}
      {cut && <span>（超过 {LIBRARY_CONTEXT_CHARACTERS.toLocaleString('en-US')} 字的部分不会发送）</span>}
      {adjust}
    </p>
  );
}
