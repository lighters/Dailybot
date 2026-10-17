import { randomUUID } from 'node:crypto';
import { LIBRARY_FULL_MESSAGE, LIBRARY_MAX_NOTES } from '../contracts/library-context.js';
import { AppError, text } from '../contracts/domain.js';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from './service.js';
import type { LibraryNote } from './workspace.js';

export type NormalizedLibraryNote = LibraryNote & { revision: number; updatedAt: string };
export interface LibraryImport { requestId: string; fileName: string; content: string }
export interface LibraryPatch { title: string; content: string }

const binaryControls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const unsafeFileName = /[/\\\u0000-\u001F\u007F-\u009F]/;

/** Bot-owned text material; edits never touch already admitted task snapshots. */
export class LibraryService {
  constructor(private store: ProductStore, private bots: BotService) {}

  private normalized(note: LibraryNote): NormalizedLibraryNote {
    return { ...note, revision: note.revision ?? 1, updatedAt: note.updatedAt ?? note.createdAt };
  }

  get(botId: string, id: string): NormalizedLibraryNote {
    this.bots.get(botId);
    const note = this.store.get<LibraryNote>('bot-library', id);
    if (!note || note.botId !== botId) throw new AppError('资料不存在', 404);
    return this.normalized(note);
  }

  private requireActive(botId: string) {
    if (this.bots.get(botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
  }

  private content(value: unknown): string {
    if (typeof value !== 'string') throw new AppError('资料内容必须是文本');
    if (!value.trim()) throw new AppError('资料内容不能为空');
    if (value.length > 12000 || Buffer.byteLength(value, 'utf8') > 64 * 1024) throw new AppError('资料内容超过 12000 字或 64 KiB');
    // JSON can represent unpaired UTF-16 surrogates; UTF-8 encoding would silently
    // replace them. Reject that loss, while preserving valid Unicode verbatim.
    if (Buffer.from(value, 'utf8').toString('utf8') !== value || binaryControls.test(value)) throw new AppError('仅支持有效 UTF-8 文本，不能包含二进制控制字符');
    return value;
  }

  private validFileName(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 120
      && !unsafeFileName.test(value) && /\.(txt|md|csv)$/i.test(value)
      && Buffer.from(value, 'utf8').toString('utf8') === value;
  }

  update(botId: string, id: string, expectedRevision: number, patch: LibraryPatch): NormalizedLibraryNote {
    return this.store.transaction(() => {
      this.requireActive(botId);
      const note = this.get(botId, id);
      if (!Number.isInteger(expectedRevision) || note.revision !== expectedRevision) throw new AppError('资料版本已更新，请重新读取后再修改', 409);
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length !== 2
        || Object.keys(patch).some(key => key !== 'title' && key !== 'content')) throw new AppError('资料修改内容无效');
      const next: NormalizedLibraryNote = { ...note, title: text(patch.title, '资料名称', 120), content: this.content(patch.content),
        revision: note.revision + 1, updatedAt: new Date().toISOString() };
      this.store.put('bot-library', id, next);
      return next;
    });
  }

  import(botId: string, input: LibraryImport): NormalizedLibraryNote {
    this.requireActive(botId);
    const requestId = text(input?.requestId, '请求标识', 160);
    if (!this.validFileName(input?.fileName)) throw new AppError('文件名须为 120 字以内的 .txt、.md 或 .csv 名称，不能包含路径或控制字符');
    const fileName = input.fileName;
    const title = text(fileName, '资料名称', 120);
    const content = this.content(input.content);
    return this.store.once(`library-import:${JSON.stringify([botId, requestId])}`, JSON.stringify({ botId, fileName, content }), () => {
      this.requireActive(botId);
      if (this.store.listWhere<LibraryNote>('bot-library', { botId }).length >= LIBRARY_MAX_NOTES) {
        throw new AppError(LIBRARY_FULL_MESSAGE);
      }
      const now = new Date().toISOString();
      const note: NormalizedLibraryNote = { id: randomUUID(), botId, title, content, fileName, revision: 1, createdAt: now, updatedAt: now };
      this.store.put('bot-library', note.id, note);
      return note;
    });
  }

  download(botId: string, id: string): { fileName: string; content: string } {
    const note = this.get(botId, id);
    const safeId = note.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 117) || 'library';
    return { fileName: this.validFileName(note.fileName) ? note.fileName : `${safeId}.md`, content: note.content };
  }
}
