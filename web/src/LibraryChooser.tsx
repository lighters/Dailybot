import { LIBRARY_CONTEXT_NOTES } from '../../src/contracts/library-context';
import type { ContextNote } from './LibraryContextLine';

type LibraryChooserProps = {
  notes: ContextNote[];
  selected: string[];
  /** Places left for notes once this message's attachments are counted. */
  limit?: number;
  onChange: (noteIds: string[]) => void;
  onClose: () => void;
};

/** Which of this Bot's notes the next message carries; newest first, at most six. */
export function LibraryChooser({ notes, selected, limit = LIBRARY_CONTEXT_NOTES, onChange, onClose }: LibraryChooserProps) {
  const full = selected.length >= limit;
  function toggle(id: string, checked: boolean) {
    onChange(checked ? [...selected, id] : selected.filter(value => value !== id));
  }
  return (
    <div className="library-chooser" role="group" aria-label="选择这次附带的资料">
      <div className="library-chooser-heading">
        <strong>这次附带哪些资料</strong>
        <span>
          已选 {selected.length} 篇，最多 {limit} 篇{limit < LIBRARY_CONTEXT_NOTES && '（其余名额给了本次附件）'}
        </span>
        <button type="button" onClick={onClose}>
          完成
        </button>
      </div>
      <ul>
        {[...notes].reverse().map(note => {
          const checked = selected.includes(note.id);
          const characters = note.document?.characters ?? note.content.length;
          return (
            <li key={note.id}>
              <label>
                <input type="checkbox" checked={checked} disabled={!checked && full} onChange={e => toggle(note.id, e.target.checked)} />
                <span>
                  {note.title} v{note.revision ?? 1}
                </span>
                <small>{characters.toLocaleString('en-US')} 字</small>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
