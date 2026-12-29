import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import type { TaskService } from '../tasks/service.js';
import type { ProductStore } from '../storage/product-store.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';
import { LIBRARY_SEARCH_QUERY_MAX, searchLibrary } from '../bots/library-search.js';
import type { LibraryRevisionRecord, TaskRecord } from '../contracts/domain.js';
import type { LibraryNote } from '../bots/workspace.js';
import { contentHash } from '../evidence/service.js';

const LIBRARY_READ_MAX_CHARACTERS = 4000;

type SnapshotItem = NonNullable<TaskRecord['librarySnapshot']>[number];
type RevisionUnavailable = { status: 'revision_unavailable'; noteId: string; revision: number };
type FrozenVersion = { status: 'available'; title: string; content: string } | RevisionUnavailable;

const readUnavailableMessage = (title: string, revision: number): string =>
  `资料《${title}》v${revision} 的历史版本已不可用，无法读取本任务冻结时的内容；` +
  '不要用其他版本代替，回答时说明这份资料无法核对。';
const searchUnavailableMessage = (titles: string[]): string =>
  `以下资料的历史版本已不可用，本次检索未包含：${titles.join('、')}。不要用其他版本代替，回答时说明这些资料无法核对。`;

/**
 * The task must see exactly the version frozen at admission. Writing a note at an unchanged revision
 * overwrites its archive row, so the archive is trusted only when its hash matches too (snapshots from
 * before R1-13 carry no hash and keep trusting it). The current note stands in for a missing archive only
 * when both its revision and its content hash match; anything else would pass newer text off under the
 * old revision label.
 */
export function frozenVersion(store: ProductStore, item: SnapshotItem): FrozenVersion {
  const rev = store.get<LibraryRevisionRecord>('bot-library-rev', `${item.noteId}:${item.revision}`);
  const archived = rev !== undefined && (item.contentHash === undefined || contentHash(rev.content) === item.contentHash);
  if (rev && archived) return { status: 'available', title: rev.title, content: rev.content };
  const current = store.get<LibraryNote>('bot-library', item.noteId);
  const same = current !== undefined
    && item.contentHash !== undefined
    && (current.revision ?? 1) === item.revision
    && contentHash(current.content) === item.contentHash;
  if (same) return { status: 'available', title: current.title, content: current.content };
  return { status: 'revision_unavailable', noteId: item.noteId, revision: item.revision };
}

export function createLibraryTools(options: {
  tasks: TaskService;
  store: ProductStore;
}): ToolRegistration[] {
  const { tasks, store } = options;

  const librarySearch = defineTool({
    name: 'library_search',
    description:
      '检索本任务冻结的资料。结果含版本、命中位置和原文片段。用 noteId 和 offset 调用 library_read 可从该处继续读。' +
      'alsoCheck 是同词的其他出处，请并列核对。排名不代表版本先后，冲突或缺失的结论标待核。',
    replay: 'safe',
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        maxLength: LIBRARY_SEARCH_QUERY_MAX,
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

      const docs: { noteId: string; revision: number; title: string; content: string }[] = [];
      const unavailable: RevisionUnavailable[] = [];
      const unavailableTitles: string[] = [];
      for (const item of snapshot) {
        const version = frozenVersion(store, item);
        if (version.status === 'revision_unavailable') {
          unavailable.push(version);
          unavailableTitles.push(`《${item.title}》v${item.revision}`);
        } else {
          docs.push({ noteId: item.noteId, revision: item.revision, title: version.title, content: version.content });
        }
      }

      const results = searchLibrary(docs, args.query);
      const output = unavailable.length === 0
        ? { results }
        : { results, unavailable, message: searchUnavailableMessage(unavailableTitles) };
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(output),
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
          maximum: LIBRARY_READ_MAX_CHARACTERS,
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

      const version = frozenVersion(store, item);
      if (version.status === 'revision_unavailable') {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ ...version, message: readUnavailableMessage(item.title, item.revision) }),
            },
          ],
        };
      }

      const title = version.title;
      const fullContent = version.content;
      const totalLength = fullContent.length;
      const offset = Math.max(0, args.offset ?? 0);
      const len = Math.min(
        LIBRARY_READ_MAX_CHARACTERS,
        Math.max(1, args.length ?? LIBRARY_READ_MAX_CHARACTERS)
      );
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
