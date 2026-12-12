import { LIBRARY_CONTEXT_NOTES, LIBRARY_NOTE_ID_CHARACTERS } from '../../src/contracts/library-context';
import { isAppSource, sameAppSource, type AppSource } from '../../src/contracts/app-source';

// Keep the existing plain-text draft key compatible. Only note IDs are stored beside it, never titles or contents.
type DraftStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const textKey = (botId: string) => `dailybot.draft.${botId}`;
const choiceKey = (botId: string) => `dailybot.draftNotes.${botId}`;
const appKey = (botId: string) => `dailybot.draftApp.${botId}`;

// A missing key uses the assistant's normal permissions. A damaged explicit choice blocks sending until reviewed.
function readSource(raw: string | null): AppSource | null | undefined {
  if (raw === null) return undefined;
  try {
    const source: unknown = JSON.parse(raw);
    if (isAppSource(source)) return source;
  } catch { /* Keep the narrower intent even if the draft record is damaged. */ }
  return null;
}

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
  return {
    text: store.getItem(textKey(botId)) ?? '',
    noteIds: readChoice(store.getItem(choiceKey(botId))),
    appSource: readSource(store.getItem(appKey(botId))),
  };
}

export function writeChatDraft(store: DraftStore, botId: string, text: string, noteIds?: string[], appSource?: AppSource | null) {
  if (noteIds) store.setItem(choiceKey(botId), JSON.stringify(noteIds));
  if (appSource !== undefined) store.setItem(appKey(botId), JSON.stringify(appSource));
  store.setItem(textKey(botId), text);
  if (!noteIds) store.removeItem(choiceKey(botId));
  if (appSource === undefined) store.removeItem(appKey(botId));
}

type Draft = ReturnType<typeof readChatDraft>;

export function sameDraft(a: Draft, b: Draft) {
  return a.text === b.text && sameAppSource(a.appSource, b.appSource)
    && JSON.stringify(a.noteIds) === JSON.stringify(b.noteIds);
}

// A send may finish after another tab has edited just the selection without changing the words.
export function clearSentDraft(store: DraftStore, botId: string, text: string, noteIds?: string[], appSource?: AppSource) {
  const saved = readChatDraft(store, botId);
  if (!sameDraft(saved, { text, noteIds, appSource })) return;
  store.removeItem(textKey(botId));
  store.removeItem(choiceKey(botId));
  store.removeItem(appKey(botId));
}
