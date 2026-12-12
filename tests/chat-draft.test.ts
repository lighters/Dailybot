import { expect, test } from 'vitest';
import { clearSentDraft, readChatDraft, sameDraft, writeChatDraft } from '../web/src/chat-draft';

function storage() {
  const data = new Map<string, string>();
  return {
    getItem(key: string) { return data.get(key) ?? null; },
    setItem(key: string, value: string) { data.set(key, value); },
    removeItem(key: string) { data.delete(key); },
  };
}

test('draft text remains compatible and explicit note scopes follow only their own assistant', () => {
  const store = storage();
  store.setItem('dailybot.draft.a', '已存在的草稿');
  expect(readChatDraft(store, 'a')).toEqual({ text: '已存在的草稿', noteIds: undefined });
  writeChatDraft(store, 'a', '已存在的草稿', []);
  writeChatDraft(store, 'b', '另一份草稿', ['note-3']);
  expect(store.getItem('dailybot.draft.b')).toBe('另一份草稿');
  expect(readChatDraft(store, 'a').noteIds).toEqual([]);
  clearSentDraft(store, 'a', '已存在的草稿', []);
  expect(readChatDraft(store, 'a')).toEqual({ text: '', noteIds: undefined });
  expect(readChatDraft(store, 'b')).toEqual({ text: '另一份草稿', noteIds: ['note-3'] });
});

test('a late receipt does not remove a newer draft with the same text but different access', () => {
  const store = storage();
  writeChatDraft(store, 'a', '相同正文', ['one']);
  writeChatDraft(store, 'a', '相同正文', []);
  clearSentDraft(store, 'a', '相同正文', ['one']);
  clearSentDraft(store, 'a', '相同正文');
  expect(readChatDraft(store, 'a')).toEqual({ text: '相同正文', noteIds: [] });
  writeChatDraft(store, 'a', '更新正文', []);
  clearSentDraft(store, 'a', '相同正文', []);
  expect(readChatDraft(store, 'a')).toEqual({ text: '更新正文', noteIds: [] });
});

test('a damaged explicit scope cannot restore automatic access to the library', () => {
  const store = storage();
  for (const value of ['[', 'null', '[""]', '[123]', JSON.stringify(Array(7).fill('note'))]) {
    store.setItem('dailybot.draftNotes.a', value);
    expect(readChatDraft(store, 'a').noteIds).toEqual([]);
  }
  writeChatDraft(store, 'a', '新任务');
  expect(readChatDraft(store, 'a').noteIds).toBeUndefined();
});

test('a selected app stays with its own draft while clearing a different tab’s sent message', () => {
  const store = storage();
  const source = { connectorId: 'feishu', resource: 'page:project', revision: 3 };
  writeChatDraft(store, 'a', '纪要', [], source);
  expect(readChatDraft(store, 'a')).toEqual({ text: '纪要', noteIds: [], appSource: source });
  expect(readChatDraft(store, 'b').appSource).toBeUndefined();
  clearSentDraft(store, 'a', '纪要', [], { ...source, revision: 2 });
  clearSentDraft(store, 'a', '纪要', []);
  expect(readChatDraft(store, 'a').appSource).toEqual(source);
  clearSentDraft(store, 'a', '纪要', [], source);
  expect(readChatDraft(store, 'a')).toEqual({ text: '', noteIds: undefined });
});

test('matches a restored draft after leaving the assistant without mistaking a changed choice for the send', () => {
  const store = storage();
  const appSource = { connectorId: 'gitee', resource: 'acme/a', revision: 1 };
  writeChatDraft(store, 'a', '周报', [], appSource);
  const sent = readChatDraft(store, 'a');
  expect(sameDraft(sent, readChatDraft(store, 'a'))).toBe(true);
  for (const changes of [{ noteIds: undefined }, { text: '周报2' }, { appSource: null }, { appSource: { ...appSource, revision: 2 } }]) {
    expect(sameDraft(sent, { ...sent, ...changes })).toBe(false);
  }
});

test('damaged app selections stay blocked until explicitly cleared', () => {
  const store = storage();
  for (const raw of ['{', 'null', '[]', '{"resource":"a"}', '{"connectorId":"gitee","resource":"a/b","revision":-1}']) {
    store.setItem('dailybot.draftApp.a', raw);
    expect(readChatDraft(store, 'a').appSource).toBeNull();
    writeChatDraft(store, 'a', '保留 app 限定', [], null);
    expect(readChatDraft(store, 'a').appSource).toBeNull();
  }
  writeChatDraft(store, 'a', '换回常规权限');
  expect(readChatDraft(store, 'a').appSource).toBeUndefined();
});
