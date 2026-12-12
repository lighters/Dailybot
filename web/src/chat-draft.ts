import { LIBRARY_CONTEXT_NOTES, LIBRARY_NOTE_ID_CHARACTERS } from '../../src/contracts/library-context';

// Keep the existing plain-text draft key compatible. Only note IDs are stored beside it, never titles or contents.
type DraftStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const textKey = (botId: string) => `dailybot.draft.${botId}`;
const choiceKey = (botId: string) => `dailybot.draftNotes.${botId}`;

function readChoice(raw: string | null): string[] | undefined {
  if (raw === null) return undefined;
  try {
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids) && ids.length <= LIBRARY_CONTEXT_NOTES
      && ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= LIBRARY_NOTE_ID_CHARACTERS)) return ids;
  } catch { /* A damaged explicit selection must not silently grant the default library scope. */ }
  return [];
}

export function readChatDraft(store: DraftStore, botId: string) {
  return { text: store.getItem(textKey(botId)) ?? '', noteIds: readChoice(store.getItem(choiceKey(botId))) };
}

export function writeChatDraft(store: DraftStore, botId: string, text: string, noteIds?: string[]) {
  if (noteIds) store.setItem(choiceKey(botId), JSON.stringify(noteIds));
  store.setItem(textKey(botId), text);
  if (!noteIds) store.removeItem(choiceKey(botId));
}

// A send may finish after another tab has edited just the selection without changing the words.
export function clearSentDraft(store: DraftStore, botId: string, text: string, noteIds?: string[]) {
  const saved = readChatDraft(store, botId);
  if (text !== saved.text || JSON.stringify(noteIds) !== JSON.stringify(saved.noteIds)) return;
  store.removeItem(textKey(botId));
  store.removeItem(choiceKey(botId));
}
