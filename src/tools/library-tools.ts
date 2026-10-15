import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import type { TaskService } from '../tasks/service.js';
import type { ProductStore } from '../storage/product-store.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';
import { searchLibrary } from '../bots/library-search.js';
import type { LibraryRevisionRecord } from '../contracts/domain.js';
import type { LibraryNote } from '../bots/workspace.js';

export function createLibraryTools(options: {
  tasks: TaskService;
  store: ProductStore;
}): ToolRegistration[] {
  const { tasks, store } = options;

  const librarySearch = defineTool({
    name: 'library_search',
    description:
      '在当前任务冻结的资料快照中检索相关片段，返回匹配分数和摘要。',
    replay: 'safe',
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        maxLength: 200,
        description: '检索关键词',
      }),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      const task = tasks.get(runId);
      const snapshot = task.librarySnapshot ?? [];
      if (snapshot.length === 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ results: [] }),
            },
          ],
        };
      }

      const docs = snapshot.map(item => {
        const rev = store.get<LibraryRevisionRecord>(
          'bot-library-rev',
          `${item.noteId}:${item.revision}`
        );
        if (rev) {
          return {
            noteId: item.noteId,
            revision: item.revision,
            title: rev.title,
            content: rev.content,
          };
        }
        const current = store.get<LibraryNote>('bot-library', item.noteId);
        return {
          noteId: item.noteId,
          revision: item.revision,
          title: item.title,
          content: current?.content ?? '',
        };
      });

      const results = searchLibrary(docs, args.query);
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ results }),
          },
        ],
      };
    },
  });

  const libraryRead = defineTool({
    name: 'library_read',
    description:
      '读取当前任务冻结资料快照中的文档全文或分页内容，单次最多返回 4000 字。',
    replay: 'safe',
    parameters: Type.Object({
      noteId: Type.String({
        minLength: 1,
        description: '资料标识',
      }),
      offset: Type.Optional(
        Type.Integer({
          minimum: 0,
          description: '起始偏移字符数，默认 0',
        })
      ),
      length: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: 4000,
          description: '读取长度，默认 4000',
        })
      ),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      const task = tasks.get(runId);
      const snapshot = task.librarySnapshot ?? [];
      const item = snapshot.find(s => s.noteId === args.noteId);
      if (!item) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ error: '资料不在本任务快照中' }),
            },
          ],
        };
      }

      const rev = store.get<LibraryRevisionRecord>(
        'bot-library-rev',
        `${item.noteId}:${item.revision}`
      );
      const current = !rev
        ? store.get<LibraryNote>('bot-library', item.noteId)
        : undefined;

      const title = rev?.title ?? item.title;
      const fullContent = rev?.content ?? current?.content ?? '';
      const totalLength = fullContent.length;
      const offset = Math.max(0, args.offset ?? 0);
      const len = Math.min(4000, Math.max(1, args.length ?? 4000));
      const content = fullContent.slice(offset, offset + len);
      const truncated = offset + len < totalLength;

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              noteId: item.noteId,
              revision: item.revision,
              title,
              offset,
              totalLength,
              content,
              truncated,
            }),
          },
        ],
      };
    },
  });

  return [librarySearch, libraryRead];
}
