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

    const rows = this.store.db
      .prepare(
        `SELECT seq, role, content FROM messages
         WHERE bot_id = ? AND seq > ? AND role IN ('user', 'assistant') AND recalled_at IS NULL
           AND (task_id IS NULL OR task_id NOT IN (
             SELECT task_id FROM messages WHERE bot_id = ? AND recalled_at IS NOT NULL AND task_id IS NOT NULL))
         ORDER BY seq ASC`
      )
      .all(botId, throughSeq, botId) as {
      seq: number;
      role: string;
      content: string;
    }[];

    if (rows.length <= 40) return undefined;

    const inFlightKey = `${botId}:${throughSeq}`;
    if (this.store.get('summary-in-flight', inFlightKey)) {
      return undefined;
    }

    const maxSeq = rows[rows.length - 1].seq;
    const parts: string[] = [];
    if (latest?.content) {
      parts.push(`上一版对话摘要：\n${latest.content}`);
    }
    parts.push('新增对话内容：');
    for (const row of rows) {
      const roleText = row.role === 'user' ? '用户' : '助手';
      parts.push(`${roleText}：${row.content}`);
    }
    parts.push(
      '请结合上一版摘要提炼上述新增内容，生成准确、连贯的最新对话摘要。'
    );

    const fullPrompt = parts.join('\n\n');
    const prompt =
      fullPrompt.length > 24000 ? fullPrompt.slice(0, 24000) : fullPrompt;

    const requestId = `summary:${botId}:${throughSeq}:${maxSeq}`;
    try {
      return this.tasks.send(botId, prompt, requestId, {
        origin: 'summary',
        onAdmitted: () => {
          this.store.put('summary-in-flight', inFlightKey, {
            botId,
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
