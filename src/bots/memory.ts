import { randomUUID } from 'node:crypto';
import { AppError, text, type BotMemory, type SharedMemory } from '../contracts/domain.js';
import {
  MEMORY_FULL_MESSAGE, MEMORY_MAX_CHARACTERS, MEMORY_MAX_ENTRIES, MEMORY_WHEN_MAX,
  SHARED_MEMORY_FULL_MESSAGE, SHARED_MEMORY_KIND, SHARED_MEMORY_MAX_ENTRIES,
} from '../contracts/memory.js';
import type { ProductStore } from '../storage/product-store.js';
import type { BotService } from './service.js';

const MEMORY_MISSING = '记忆不存在';

/** Per-Bot memories the user confirmed; the model only ever proposes, this service only writes on user action. */
export class MemoryService {
  constructor(private store: ProductStore, private bots: BotService) {}

  list(botId: string): BotMemory[] {
    this.bots.get(botId);
    return this.store.listWhere<BotMemory>('bot-memory', { botId });
  }

  private memory(botId: string, id: string): BotMemory {
    this.bots.get(botId);
    const record = this.store.get<BotMemory>('bot-memory', id);
    if (!record || record.botId !== botId) throw new AppError(MEMORY_MISSING, 404);
    return record;
  }

  private content(value: unknown): string {
    return text(value, '记忆内容', MEMORY_MAX_CHARACTERS);
  }

  /** An empty condition means "always": the field is left out rather than stored blank. */
  private when(value: unknown): { when?: string } {
    const when = text(value ?? '', '使用条件', MEMORY_WHEN_MAX, false);
    return when ? { when } : {};
  }

  add(botId: string, input: { content: string; when?: string; requestId: string; sourceTaskId?: string }): BotMemory {
    const requestId = text(input.requestId, '请求标识', 160);
    const content = this.content(input.content);
    const condition = this.when(input.when);
    const fingerprint = JSON.stringify({ botId, content, ...condition });
    return this.store.once(`memory:${JSON.stringify([botId, requestId])}`, fingerprint, () => {
      if (this.bots.get(botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      if (this.list(botId).length >= MEMORY_MAX_ENTRIES) throw new AppError(MEMORY_FULL_MESSAGE);
      const now = new Date().toISOString();
      const memory: BotMemory = {
        id: randomUUID(), botId, content, revision: 1, createdAt: now, updatedAt: now, ...condition,
        ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
      };
      this.store.put('bot-memory', memory.id, memory);
      return memory;
    });
  }

  /** The fields a new revision changes; `when` left out keeps the condition, an empty string clears it. */
  private revision(current: SharedMemory, expectedRevision: number, content: string, when?: string) {
    if (!Number.isInteger(expectedRevision) || current.revision !== expectedRevision) {
      throw new AppError('记忆已更新，请重新读取后再修改', 409);
    }
    const condition = when === undefined ? (current.when ? { when: current.when } : {}) : this.when(when);
    return { ...condition, content: this.content(content), revision: current.revision + 1, updatedAt: new Date().toISOString() };
  }

  update(botId: string, id: string, expectedRevision: number, content: string, when?: string): BotMemory {
    return this.store.transaction(() => {
      const current = this.memory(botId, id);
      const { when: _replaced, ...rest } = current;
      const next: BotMemory = { ...rest, ...this.revision(current, expectedRevision, content, when) };
      this.store.put('bot-memory', id, next);
      return next;
    });
  }

  remove(botId: string, id: string) {
    this.memory(botId, id);
    this.store.remove('bot-memory', id);
    return { deleted: true };
  }

  listShared(): SharedMemory[] {
    return this.store.list<SharedMemory>(SHARED_MEMORY_KIND);
  }

  private shared(id: string): SharedMemory {
    const record = this.store.get<SharedMemory>(SHARED_MEMORY_KIND, id);
    if (!record) throw new AppError(MEMORY_MISSING, 404);
    return record;
  }

  addShared(input: { content: string; when?: string; requestId: string }): SharedMemory {
    const requestId = text(input.requestId, '请求标识', 160);
    const content = this.content(input.content);
    const condition = this.when(input.when);
    return this.store.once(`shared-memory:${requestId}`, JSON.stringify({ content, ...condition }), () => {
      if (this.listShared().length >= SHARED_MEMORY_MAX_ENTRIES) throw new AppError(SHARED_MEMORY_FULL_MESSAGE);
      const now = new Date().toISOString();
      const memory: SharedMemory = { id: randomUUID(), content, revision: 1, createdAt: now, updatedAt: now, ...condition };
      this.store.put(SHARED_MEMORY_KIND, memory.id, memory);
      return memory;
    });
  }

  updateShared(id: string, expectedRevision: number, content: string, when?: string): SharedMemory {
    return this.store.transaction(() => {
      const current = this.shared(id);
      const { when: _replaced, ...rest } = current;
      const next: SharedMemory = { ...rest, ...this.revision(current, expectedRevision, content, when) };
      this.store.put(SHARED_MEMORY_KIND, id, next);
      return next;
    });
  }

  removeShared(id: string) {
    this.shared(id);
    this.store.remove(SHARED_MEMORY_KIND, id);
    return { deleted: true };
  }
}
