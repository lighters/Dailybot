import { LIBRARY_CONTEXT_NOTES } from '../../src/contracts/library-context';
import type { ContextNote } from './LibraryContextLine';

type LibraryChooserProps = {
  notes: ContextNote[];
  selected: string[];
  onChange: (noteIds: string[]) => void;
  onClose: () => void;
};

/** Which of this Bot's notes the next message carries; newest first, at most six. */
export function LibraryChooser({ notes, selected, onChange, onClose }: LibraryChooserProps) {
  const full = selected.length >= LIBRARY_CONTEXT_NOTES;
  function toggle(id: string, checked: boolean) {
    onChange(checked ? [...selected, id] : selected.filter(value => value !== id));
  }
  return (
    <div className="library-chooser" role="group" aria-label="选择这次附带的资料">
      <div className="library-chooser-heading">
        <strong>这次附带哪些资料</strong>
        <span>已选 {selected.length} 篇，最多 {LIBRARY_CONTEXT_NOTES} 篇</span>
        <button type="button" onClick={onClose}>完成</button>
      </div>
      <ul>
        {[...notes].reverse().map(note => {
          const checked = selected.includes(note.id);
          const characters = note.document?.characters ?? note.content.length;
          return (
            <li key={note.id}>
              <label>
                <input type="checkbox" checked={checked} disabled={!checked && full} onChange={e => toggle(note.id, e.target.checked)} />
                <span>{note.title} v{note.revision ?? 1}</span>
                <small>{characters.toLocaleString('en-US')} 字</small>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
