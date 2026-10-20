import { LIBRARY_CONTEXT_CHARACTERS } from '../../src/contracts/library-context';

export type ContextNote = {
  id: string; title: string; content: string; revision?: number; document?: { characters: number }; fromResult?: { taskId: string };
};

type LibraryContextLineProps = {
  notes: ContextNote[];
  loading?: boolean;
  /** How many notes the Bot has in all; with some but none chosen the line says so instead of disappearing. */
  total?: number;
  /** Files attached for this message only; they are listed as chips, so the line only counts them. */
  attachments?: number;
  chooserOpen?: boolean;
  onAdjust?: () => void;
};

export function LibraryContextLine(props: LibraryContextLineProps) {
  const { notes, loading = false, total = notes.length, attachments = 0, chooserOpen = false, onAdjust } = props;
  if (loading) return <p className="library-context-line">正在读取这个助手的资料…</p>;
  const attached = attachments > 0 ? ` + ${attachments} 个本次附件` : '';
  if (total === 0) return attachments > 0 ? <p className="library-context-line">下次发送会附带 {attachments} 个本次附件。</p> : null;
  const adjust = onAdjust && (
    <button type="button" className="library-context-adjust" aria-expanded={chooserOpen} onClick={onAdjust}>
      调整
    </button>
  );
  if (notes.length === 0) {
    return (
      <p className="library-context-line">
        {attachments > 0 ? `这次只附带 ${attachments} 个本次附件，不带资料。` : '这次不附带资料。'}
        {adjust}
      </p>
    );
  }
  const cut = notes.some(note => (note.document?.characters ?? note.content.length) > LIBRARY_CONTEXT_CHARACTERS);
  return (
    <p className="library-context-line">
      下次发送会附带 {notes.length} 篇资料{attached}：{notes.map(note => `${note.title} v${note.revision ?? 1}`).join('、')}
      {cut && <span>（超过 {LIBRARY_CONTEXT_CHARACTERS.toLocaleString('en-US')} 字的部分不直接附上，助手需要时会检索全文）</span>}
      {adjust}
    </p>
  );
}
