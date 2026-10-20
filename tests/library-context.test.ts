import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { contextNotes, LIBRARY_CONTEXT_CHARACTERS, LIBRARY_CONTEXT_NOTES } from '../src/contracts/library-context';
import { LibraryContextLine } from '../web/src/LibraryContextLine';
import { TaskLibrarySnapshot } from '../web/src/TaskArtifacts';
import type { TaskRecord } from '../src/contracts/domain';

describe('library context selection', () => {
  it('sends the newest notes, up to the context limit', () => {
    const notes = Array.from({ length: 9 }, (_, i) => ({ id: `n${i}` }));
    expect(contextNotes(notes).map(n => n.id)).toEqual(['n3', 'n4', 'n5', 'n6', 'n7', 'n8']);
    expect(contextNotes(notes)).toHaveLength(LIBRARY_CONTEXT_NOTES);
    expect(contextNotes([])).toEqual([]);
  });
});

describe('composer library line', () => {
  function note(index: number, length = 100) {
    return { id: `n${index}`, title: `资料 ${index}`, content: 'x'.repeat(length), revision: 1 };
  }

  it('lists what the next message will carry, with versions and a cut-off warning', () => {
    const html = renderToStaticMarkup(createElement(LibraryContextLine, {
      notes: [{ ...note(1), revision: 2 }, note(2, LIBRARY_CONTEXT_CHARACTERS + 1)],
    }));
    expect(html).toContain('下次发送会附带 2 篇资料');
    expect(html).toContain('资料 1 v2');
    expect(html).toContain('资料 2 v1');
    expect(html).toContain('超过 2,000 字的部分不直接附上，助手需要时会检索全文');
  });

  it('stays hidden when the Bot has no material', () => {
    expect(renderToStaticMarkup(createElement(LibraryContextLine, { notes: [] }))).toBe('');
  });
});

describe('library context line while switching Bots', () => {
  it('says the material is being read instead of claiming there is none', () => {
    const html = renderToStaticMarkup(createElement(LibraryContextLine, { notes: [], loading: true }));
    expect(html).toContain('正在读取这个助手的资料');
    expect(renderToStaticMarkup(createElement(LibraryContextLine, { notes: [], loading: false }))).toBe('');
  });
});

describe('library context line for uploaded documents', () => {
  it('warns about the cut from the document size, not from the list preview', () => {
    const html = renderToStaticMarkup(createElement(LibraryContextLine, {
      notes: [{ id: 'd', title: '周报.pdf', content: '预览', revision: 1, document: { characters: 30000 } }],
    }));
    expect(html).toContain('超过 2,000 字的部分不直接附上，助手需要时会检索全文');
  });
});

describe('task input snapshot', () => {
  it('names the material the assistant could still search beyond what was attached', () => {
    const context = [{ id: 'a', title: '纪要', content: '正文', revision: 1, truncated: false }];
    const snapshot = [
      { noteId: 'a', revision: 1, title: '纪要', length: 2 },
      { noteId: 'b', revision: 1, title: '旧备忘', length: 9 },
    ];
    const task = { taskId: 't', libraryContext: context, librarySnapshot: snapshot } as unknown as TaskRecord;
    const html = renderToStaticMarkup(createElement(TaskLibrarySnapshot, { task }));
    expect(html).toContain('另有 1 篇资料可供助手检索：旧备忘');
  });
});
