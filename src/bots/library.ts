import { withDigest } from '../contracts/digest.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ATTACHMENT_MISSING, LIBRARY_DOCUMENT_BYTES, LIBRARY_DOCUMENT_CHARACTERS, LIBRARY_FULL_MESSAGE, LIBRARY_MAX_NOTES,
  LIBRARY_NOTE_CHARACTERS, LIBRARY_TITLE_CHARACTERS,
} from '../contracts/library-context.js';
import { extractDocument } from './document-extract.js';
import {
  AppError, text, type BotAttachment, type LibraryDocument, type LibraryRevisionRecord, type TaskRecord,
} from '../contracts/domain.js';
import { deliverableFileName, deliverableId, type Deliverable } from '../contracts/deliverable.js';
import { ProductStore } from '../storage/product-store.js';
import { PageService } from '../tasks/pages.js';
import { BotService } from './service.js';
import type { LibraryNote } from './workspace.js';

export type NormalizedLibraryNote = LibraryNote & { revision: number; updatedAt: string };
export interface LibraryImport { requestId: string; fileName: string; content: string }
/** An uploaded PDF or DOCX; `bytes` is the file itself, base64 encoded. */
export interface LibraryDocumentImport { requestId: string; fileName: string; bytes: string }
export type OriginalFile = { fileName: string; contentType: string; bytes: Buffer };
/** Text (`content`) or a PDF / DOCX (`bytes`, base64) given with one message. */
export interface AttachmentInput { requestId: string; fileName: string; content?: string; bytes?: string }
/** The upload's HTTP body, for a chat's attachments and a group's alike. */
export const ATTACHMENT_BODY_BYTES = 12 * 1024 * 1024;
export const ATTACHMENT_BODY_SCHEMA = {
  type: 'object', required: ['requestId', 'fileName'], additionalProperties: false,
  properties: {
    requestId: { type: 'string', minLength: 1, maxLength: 160 },
    fileName: { type: 'string', maxLength: LIBRARY_TITLE_CHARACTERS },
    content: { type: 'string', maxLength: LIBRARY_NOTE_CHARACTERS }, bytes: { type: 'string', maxLength: 11 * 1024 * 1024 },
  },
} as const;
/** Unsent attachments older than this are removed at host start. */
export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
const DOCUMENT_TYPES: Record<LibraryDocument['kind'], string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const PLAIN_LIMIT_MESSAGE = '资料内容超过 12000 字或 64 KiB';
const NOT_A_RESULT = '这条回复不是成果，不能存入资料';
const GROUP_RESULT_NOT_IN_LIBRARY = '群聊里的成果不能存入某位助手的资料';
const RESULT_TOO_LONG = '成果超过 12000 字或 64 KiB，暂不能存入资料；可以先下载 Markdown 保存';
export interface LibraryPatch { title: string; content: string }

const binaryControls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const unsafeFileName = /[/\\\u0000-\u001F\u007F-\u009F]/;

/** Bot-owned text material; edits never touch already admitted task snapshots. */
export class LibraryService {
  /** `filesDir` keeps uploaded originals next to the product database; one file per document note, named by note id. */
  constructor(private store: ProductStore, private bots: BotService, private filesDir?: string) {}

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

  private content(value: unknown, characters = 12000): string {
    if (typeof value !== 'string') throw new AppError('资料内容必须是文本');
    if (!value.trim()) throw new AppError('资料内容不能为空');
    const plainTooLarge = value.length > 12000 || Buffer.byteLength(value, 'utf8') > 64 * 1024;
    if (characters === 12000 && plainTooLarge) throw new AppError(PLAIN_LIMIT_MESSAGE);
    if (value.length > characters) throw new AppError(`资料内容超过 ${characters.toLocaleString('en-US')} 字`);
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
      const limit = note.document ? LIBRARY_DOCUMENT_CHARACTERS : undefined;
      const content = this.content(patch.content, limit);
      const next: NormalizedLibraryNote = { ...note, title: text(patch.title, '资料名称', 120), content,
        ...(note.document ? { document: { ...note.document, characters: content.length, truncated: false } } : {}),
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

  private documentKind(fileName: unknown): LibraryDocument['kind'] {
    if (typeof fileName !== 'string' || fileName.length === 0 || fileName.length > 120 || unsafeFileName.test(fileName)
      || Buffer.from(fileName, 'utf8').toString('utf8') !== fileName) {
      throw new AppError('文件名须为 120 字以内的 .pdf 或 .docx 名称，不能包含路径或控制字符');
    }
    const match = /\.(pdf|docx)$/i.exec(fileName);
    if (!match) throw new AppError('只能导入 .pdf 或 .docx 文件');
    return match[1].toLowerCase() as LibraryDocument['kind'];
  }

  private decoded(value: unknown): Buffer {
    if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new AppError('文件内容无效，请重新选择文件');
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length === 0) throw new AppError('文件内容无效，请重新选择文件');
    if (bytes.length > LIBRARY_DOCUMENT_BYTES) throw new AppError('文件超过 8 MiB，请拆分后再导入');
    return bytes;
  }

  private originalPath(id: string): string {
    if (!this.filesDir) throw new AppError('这个环境没有配置文件目录，无法保存原文件', 500);
    return join(this.filesDir, id);
  }

  private async parsedDocument(fileName: unknown, encoded: unknown) {
    const kind = this.documentKind(fileName);
    const bytes = this.decoded(encoded);
    const extracted = await extractDocument(kind, bytes);
    const truncated = extracted.text.length > LIBRARY_DOCUMENT_CHARACTERS;
    const content = truncated ? extracted.text.slice(0, LIBRARY_DOCUMENT_CHARACTERS) : extracted.text;
    const document: LibraryDocument = {
      kind, ...(extracted.pages !== undefined ? { pages: extracted.pages } : {}),
      characters: extracted.text.length, truncated, bytes: bytes.length,
    };
    return { bytes, content, document };
  }

  private saveOriginal(id: string, bytes: Buffer) {
    const path = this.originalPath(id);
    mkdirSync(this.filesDir!, { recursive: true, mode: 0o700 });
    writeFileSync(path, bytes, { mode: 0o600 });
  }

  /** Parses outside the write, then saves the original file and the note together under the request id. */
  async importDocument(botId: string, input: LibraryDocumentImport): Promise<NormalizedLibraryNote> {
    this.requireActive(botId);
    const requestId = text(input?.requestId, '请求标识', 160);
    const fileName = input?.fileName;
    const { bytes, content, document } = await this.parsedDocument(fileName, input?.bytes);
    const signature = JSON.stringify({ botId, fileName, content, document });
    return this.store.once(`library-import:${JSON.stringify([botId, requestId])}`, signature, () => {
      this.requireActive(botId);
      if (this.store.listWhere<LibraryNote>('bot-library', { botId }).length >= LIBRARY_MAX_NOTES) {
        throw new AppError(LIBRARY_FULL_MESSAGE);
      }
      const now = new Date().toISOString();
      const note: NormalizedLibraryNote = {
        id: randomUUID(), botId, title: text(fileName, '资料名称', 120), content, fileName, document, revision: 1,
        createdAt: now, updatedAt: now,
      };
      this.saveOriginal(note.id, bytes);
      this.store.put('bot-library', note.id, note);
      return note;
    });
  }

  private revisionRecord(attachment: BotAttachment): LibraryRevisionRecord {
    return {
      noteId: attachment.id, botId: attachment.botId, revision: 1, title: attachment.title, content: attachment.content,
      fileName: attachment.fileName, createdAt: attachment.createdAt,
    };
  }

  /** A file for the next message only. The revision record lets library_search / library_read reach it like a note. */
  async attach(botId: string, input: AttachmentInput, groupId?: string): Promise<BotAttachment> {
    this.requireActive(botId);
    const requestId = text(input?.requestId, '请求标识', 160);
    const fileName = input?.fileName;
    let content: string;
    let document: LibraryDocument | undefined;
    let bytes: Buffer | undefined;
    if (typeof input?.bytes === 'string') {
      ({ bytes, content, document } = await this.parsedDocument(fileName, input.bytes));
    } else {
      if (!this.validFileName(fileName)) throw new AppError('文件名须为 120 字以内的 .txt、.md、.csv、.pdf 或 .docx 名称，不能包含路径或控制字符');
      content = this.content(input?.content);
    }
    const signature = JSON.stringify({ botId, fileName, content, document, ...(groupId ? { groupId } : {}) });
    return this.store.once(`attachment:${JSON.stringify([botId, requestId])}`, signature, () => {
      this.requireActive(botId);
      const attachment: BotAttachment = {
        id: randomUUID(), botId, title: text(fileName, '资料名称', 120), content, fileName: fileName as string,
        createdAt: new Date().toISOString(), ...(document ? { document } : {}), ...(groupId ? { groupId } : {}),
      };
      if (bytes) this.saveOriginal(attachment.id, bytes);
      this.store.put('bot-attachment', attachment.id, attachment);
      this.store.put('bot-library-rev', `${attachment.id}:1`, this.revisionRecord(attachment));
      return attachment;
    });
  }

  /** The assistant's own chat; files given in a group it hosts belong to that group. */
  attachments(botId: string): BotAttachment[] {
    this.bots.get(botId);
    return this.store.listWhere<BotAttachment>('bot-attachment', { botId }).filter(attachment => !attachment.groupId);
  }

  groupAttachments(groupId: string): BotAttachment[] {
    return this.store.listWhere<BotAttachment>('bot-attachment', { groupId });
  }

  /** A chat's attachment is not a group's, and one group's is not another's. */
  private attachment(botId: string, id: string, groupId?: string): BotAttachment {
    this.bots.get(botId);
    const record = this.store.get<BotAttachment>('bot-attachment', id);
    if (!record || record.botId !== botId || record.groupId !== groupId) throw new AppError(ATTACHMENT_MISSING, 404);
    return record;
  }

  /** Saving an attachment as a note keeps its id, so its original file and revision record stay valid. */
  keep(botId: string, id: string): NormalizedLibraryNote {
    return this.store.transaction(() => {
      this.requireActive(botId);
      const attachment = this.attachment(botId, id);
      if (this.store.listWhere<LibraryNote>('bot-library', { botId }).length >= LIBRARY_MAX_NOTES) throw new AppError(LIBRARY_FULL_MESSAGE);
      const now = new Date().toISOString();
      const note: NormalizedLibraryNote = {
        id: attachment.id, botId, title: attachment.title, content: attachment.content, fileName: attachment.fileName,
        ...(attachment.document ? { document: attachment.document } : {}), revision: 1, createdAt: now, updatedAt: now,
      };
      this.store.remove('bot-attachment', id);
      this.store.put('bot-library', note.id, note);
      return note;
    });
  }

  /**
   * Saves a result as a note that names it. The note id comes from the task, so a repeated save returns the same note
   * rather than a second copy, and a note the user deleted can be saved again.
   */
  saveResult(botId: string, taskId: string): { note: NormalizedLibraryNote; created: boolean } {
    return this.store.transaction(() => {
      this.requireActive(botId);
      const task = this.store.get<TaskRecord>('task', taskId);
      if (!task || task.botId !== botId) throw new AppError('成果不存在', 404);
      const deliverable = this.store.get<Deliverable>('deliverable', deliverableId(taskId));
      if (!deliverable || task.messageRecalledAt ||
        (!deliverable.page && (task.status !== 'succeeded' || !task.response))) {
        throw new AppError(NOT_A_RESULT, 409);
      }
      // What was said in a group stays with the group; it does not become one member's Library note.
      if (deliverable.groupId || task.groupId) throw new AppError(GROUP_RESULT_NOT_IN_LIBRARY, 409);
      if (deliverable.page && task.parentTaskId) {
        throw new AppError('交办文档不能存入专业助手的私有资料，请在原聊天中查看或下载', 409);
      }
      const page = deliverable.page ? new PageService(this.store).read(deliverable.id) : undefined;
      const id = `result:${taskId}`;
      const existing = this.store.get<LibraryNote>('bot-library', id);
      if (existing) return { note: this.normalized(existing), created: false };
      const notice = page?.simulated ? '> 模拟 Provider：未进行真实专业分析\n\n' : '';
      const content = page ? `${notice}${page.content}` : withDigest(task.response!, task.digest);
      if (content.length > LIBRARY_NOTE_CHARACTERS || Buffer.byteLength(content, 'utf8') > 64 * 1024) {
        throw new AppError(RESULT_TOO_LONG);
      }
      if (this.store.listWhere<LibraryNote>('bot-library', { botId }).length >= LIBRARY_MAX_NOTES) throw new AppError(LIBRARY_FULL_MESSAGE);
      // Revision rows outlive a deleted note and earlier tasks read them by id and revision, so a note saved again
      // continues after the last stored revision instead of rewriting it.
      let revision = 1;
      while (this.store.get<LibraryRevisionRecord>('bot-library-rev', `${id}:${revision}`)) revision += 1;
      const now = new Date().toISOString();
      const note: NormalizedLibraryNote = {
        id, botId, title: deliverable.title, content,
        fileName: deliverableFileName(deliverable.title, deliverable.version, new Date(deliverable.createdAt)),
        fromResult: { taskId, version: deliverable.version }, revision, createdAt: now, updatedAt: now,
      };
      this.store.put('bot-library', id, note);
      return { note, created: true };
    });
  }

  discard(botId: string, id: string, groupId?: string) {
    const attachment = this.store.transaction(() => {
      const record = this.attachment(botId, id, groupId);
      this.store.remove('bot-attachment', id);
      this.store.remove('bot-library-rev', `${id}:1`);
      return record;
    });
    if (attachment.document && this.filesDir) rmSync(this.originalPath(id), { force: true });
    return { deleted: true };
  }

  /**
   * Runs at host start, under the host lock. Sending a message consumes its attachments inside the admission
   * transaction, where no file can be removed safely, so an original that no note or pending attachment names
   * any more is removed here; the task keeps the text through its snapshot and revision record.
   */
  sweepAttachments(now = Date.now()) {
    for (const attachment of this.store.list<BotAttachment>('bot-attachment')) {
      if (now - Date.parse(attachment.createdAt) > ATTACHMENT_TTL_MS) this.discard(attachment.botId, attachment.id, attachment.groupId);
    }
    if (!this.filesDir || !existsSync(this.filesDir)) return;
    for (const id of readdirSync(this.filesDir)) {
      const named = this.store.get('bot-library', id) !== undefined || this.store.get('bot-attachment', id) !== undefined;
      if (!named) rmSync(join(this.filesDir, id), { force: true });
    }
  }

  async original(botId: string, id: string): Promise<OriginalFile> {
    const note = this.get(botId, id);
    if (!note.document) throw new AppError('这条资料不是上传的文档', 404);
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.originalPath(note.id));
    } catch {
      throw new AppError('原文件不存在，可能在备份恢复时丢失', 404);
    }
    const fileName = /\.(pdf|docx)$/i.test(note.fileName ?? '') ? note.fileName! : `${note.id}.${note.document.kind}`;
    return { fileName, contentType: DOCUMENT_TYPES[note.document.kind], bytes };
  }

  delete(botId: string, id: string) {
    const note = this.get(botId, id);
    this.store.remove('bot-library', id);
    if (note.document && this.filesDir) rmSync(this.originalPath(id), { force: true });
    return { deleted: true };
  }

  download(botId: string, id: string): { fileName: string; content: string } {
    const note = this.get(botId, id);
    const safeId = note.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 117) || 'library';
    return { fileName: this.validFileName(note.fileName) ? note.fileName : `${safeId}.md`, content: note.content };
  }
}
