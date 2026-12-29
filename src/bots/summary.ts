import { randomUUID } from 'node:crypto';
import { AppError, type BotSummary, type TaskRecord } from '../contracts/domain.js';
import { ModelAdmissionError } from '../contracts/model-availability.js';
import type { ProductStore } from '../storage/product-store.js';
import type { TaskService } from '../tasks/service.js';
import type { BotService } from './service.js';

export interface ContextSettings {
  autoSummary: boolean;
}

export const DEFAULT_CONTEXT_SETTINGS: Readonly<ContextSettings> = {
  autoSummary: false,
};

export function readContextSettings(store: ProductStore): ContextSettings {
  return (
    store.get<ContextSettings>('settings', 'context') ?? {
      ...DEFAULT_CONTEXT_SETTINGS,
    }
  );
}

export function updateContextSettings(
  store: ProductStore,
  input: unknown
): ContextSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('上下文设置无效');
  }
  const autoSummary = (input as { autoSummary?: unknown }).autoSummary;
  if (typeof autoSummary !== 'boolean') {
    throw new AppError('autoSummary 必须是布尔值');
  }
  const settings: ContextSettings = { autoSummary };
  store.put('settings', 'context', settings);
  return settings;
}

export const SUMMARY_CHARACTERS = 24_000;
const SUMMARY_THRESHOLD = 40;
const SUMMARY_WINDOW = 64;
const PREVIOUS_SUMMARY_CHARACTERS = 6_000;
const SUMMARY_FOOTER = '\n\n请结合上一版摘要提炼上述新增内容，生成准确、连贯的最新对话摘要。';
const IN_FLIGHT = 'summary-in-flight';
const LATEST = 'bot-summary-latest';
type Ticket = { botId: string; throughSeq: number; maxSeq: number; taskId?: string; partial?: BotSummary['partial'] };
const ticketId = (botId: string, through: number) => `${botId}:${through}`;

/** Runs in the task transaction. An old or interrupted attempt cannot overwrite a newer cursor. */
export function settleSummary(store: ProductStore, task: TaskRecord) {
  if (task.origin !== 'summary') return;
  const { botId, taskId } = task;
  const previous = store.get<BotSummary>(LATEST, botId);
  const id = ticketId(botId, previous?.throughSeq ?? 0);
  const ticket = store.get<Ticket>(IN_FLIGHT, id);
  if (!ticket || (ticket.taskId && ticket.taskId !== taskId)) return;
  store.remove(IN_FLIGHT, id);
  if (task.status !== 'succeeded' || !task.response?.trim() || task.responseTruncated || !readContextSettings(store).autoSummary) return;
  const version = (previous?.version ?? 0) + 1;
  const next: BotSummary = {
    botId, version, throughSeq: ticket.maxSeq, content: task.response, sourceTaskId: taskId, createdAt: new Date().toISOString(),
    ...(ticket.partial ? { partial: ticket.partial } : {}),
  };
  store.put('bot-summary', `${botId}:${version}`, next);
  store.put(LATEST, botId, next);
}

/** A recalled exchange cannot be carried forward inside an earlier or still-running summary. */
export function invalidateSummary(store: ProductStore, botId: string, seq: number) {
  const previous = store.get<BotSummary>(LATEST, botId);
  const id = ticketId(botId, previous?.throughSeq ?? 0);
  const flight = store.get<Ticket>(IN_FLIGHT, id);
  if (previous && (previous.partial?.seq ?? previous.throughSeq) >= seq) store.remove(LATEST, botId);
  if (!flight || (flight.partial?.seq ?? flight.maxSeq) < seq) return [];
  store.remove(IN_FLIGHT, id);
  return store.listWhere<TaskRecord>('task', { botId, status: ['queued', 'running'] })
    .filter(t => t.origin === 'summary' && (!flight.taskId || t.taskId === flight.taskId)).map(t => t.taskId);
}

export class SummaryService {
  constructor(
    private store: ProductStore,
    private tasks: TaskService,
    private bots: BotService
  ) {}

  getLatest(botId: string): BotSummary | undefined {
    return this.store.get<BotSummary>('bot-summary-latest', botId);
  }

  maybeAdmit(botId: string): TaskRecord | undefined {
    const settings = readContextSettings(this.store);
    if (!settings.autoSummary) return undefined;

    let bot;
    try {
      bot = this.bots.get(botId);
    } catch {
      return undefined;
    }
    if (bot.status !== 'active') return undefined;

    const latest = this.getLatest(botId);
    const throughSeq = latest?.throughSeq ?? 0;

    const inFlightKey = ticketId(botId, throughSeq);
    const existing = this.store.get<Ticket>(IN_FLIGHT, inFlightKey);
    if (existing) {
      // Older hosts did not keep a task id and could strand the marker on failure.
      if (this.store.listWhere<TaskRecord>('task', { botId, status: ['queued', 'running'] })
        .some(t => t.origin === 'summary' && (!existing.taskId || existing.taskId === t.taskId))) return undefined;
      this.store.remove(IN_FLIGHT, inFlightKey);
    }
    const rows = this.store.contextWindow(botId, throughSeq, SUMMARY_WINDOW, 'earliest');
    if (!rows.length || (!latest?.partial && rows.length <= SUMMARY_THRESHOLD)) return undefined;

    let maxSeq = throughSeq;
    let partial: BotSummary['partial'];
    const previous = latest?.content.slice(0, PREVIOUS_SUMMARY_CHARACTERS);
    let text = (previous ? `上一版对话摘要：\n${previous}\n\n` : '') + '新增对话内容：';
    const budget = SUMMARY_CHARACTERS - SUMMARY_FOOTER.length;
    for (const row of rows) {
      const offset = latest?.partial && latest.partial.seq === row.seq ? latest.partial.offset : 0;
      const heading = `\n\n${row.role === 'user' ? '用户' : '助手'}${offset ? '（续）' : ''}：`;
      const line = heading + row.content.slice(offset);
      if (text.length + line.length > budget) {
        if (maxSeq > throughSeq) break;
        const clipped = '（下次接续）';
        const included = line.slice(0, budget - text.length - clipped.length).replace(/[\uD800-\uDBFF]$/u, '');
        text += included + clipped;
        partial = { seq: row.seq!, offset: offset + included.length - heading.length };
        break;
      }
      text += line;
      maxSeq = row.seq!;
    }
    const prompt = text + SUMMARY_FOOTER;
    const requestId = `summary:${randomUUID()}`;
    try {
      return this.tasks.send(botId, prompt, requestId, {
        origin: 'summary',
        onAdmitted: task => {
          this.store.put(IN_FLIGHT, inFlightKey, {
            botId, taskId: task.taskId, partial,
            throughSeq,
            maxSeq,
            admittedAt: new Date().toISOString(),
          });
        },
      });
    } catch (error) {
      if (error instanceof ModelAdmissionError) return undefined;
      throw error;
    }
  }
}
