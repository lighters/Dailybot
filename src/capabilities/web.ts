import { createHash, randomUUID } from 'node:crypto';
import type { CapabilityResult } from '../contracts/work.js';
import { unavailable } from '../evidence/service.js';
import type { ProductStore } from '../storage/product-store.js';
import type { TaskService } from '../tasks/service.js';
import type { BotService } from '../bots/service.js';
import type { BotCapabilityService } from '../bots/capabilities.js';
import {
  cutPageText, fallbackAddress, fetchPublicPage, PAGE_URL_CHARACTERS, scriptShell, type PublicPage,
} from '../connectors/web-fetch.js';
import { modelProxy } from '../models/network.js';
import type { SearchProvider } from '../connectors/search.js';
import { AppError } from '../contracts/domain.js';
import { SEARCH_DAILY_DEFAULT, SEARCH_DAILY_MAX } from '../contracts/search.js';
import { shanghaiDayWindow } from '../models/budget-settings.js';

export const WEB_SEARCH_QUERY_MAX = 200;
const PAGE_READ_FAILED = '网页读取失败：';
const FETCH_NETWORK_ERROR = '网络错误或网站没有响应';
const searchLimitPerTask = (limit: number) => `本任务已搜索 ${limit} 次，达到上限；请用已有的搜索结果回答，不要再搜索。`;
const fetchLimitReached = (limit: number) => `本任务已读取 ${limit} 个网页，达到上限；请用已经读到的内容回答。`;

/** fetchPublicPage words its own refusals in Chinese; a raw network error is replaced, it may name internal hosts. */
function readableFetchError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /[\u4e00-\u9fff]/u.test(message) ? message : FETCH_NETWORK_ERROR;
}

export interface WebEvidence {
  evidenceId: string;
  botId: string;
  taskId: string;
  url: string;
  finalUrl: string;
  title: string;
  hash: string;
  excerpt: string;
  readAt: string;
  /** Set when the user's search provider read the page because the direct read could not. */
  readBy?: 'deepseek';
}

export interface WebCapabilityPort {
  invoke(
    name: 'web.fetch' | 'web.search',
    args: unknown,
    runId: string,
    signal?: AbortSignal
  ): Promise<CapabilityResult>;
}

const SEARCH_BUDGET_KEY = 'search-budget';

interface SearchBudget {
  dailyLimit: number;
}

export function readSearchBudget(store: ProductStore): SearchBudget {
  return store.get<SearchBudget>('settings', SEARCH_BUDGET_KEY) ?? { dailyLimit: SEARCH_DAILY_DEFAULT };
}

export function updateSearchBudget(store: ProductStore, input: unknown): SearchBudget {
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>).dailyLimit : undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > SEARCH_DAILY_MAX) {
    throw new AppError(`每日联网搜索上限应为 0–${SEARCH_DAILY_MAX} 的整数`);
  }
  const budget = { dailyLimit: value };
  store.put('settings', SEARCH_BUDGET_KEY, budget);
  return budget;
}

// A page DeepSeek read after the direct read failed: billed by the search provider, so it counts like a search.
const PAGE_FALLBACK_CALL = 'web.fetch.deepseek';

type ReadPage = PublicPage & { readBy?: 'deepseek' };

/** Reads a page through the user's search provider when the direct read cannot. */
interface PageReader {
  canReadPages(): boolean;
  readPage(url: string, signal?: AbortSignal): Promise<{ title: string; text: string }>;
}

/**
 * Search-provider calls started today (Shanghai day) — searches and fallback page reads — whatever their outcome:
 * a failed or cancelled one may still have been billed.
 */
export function todaySearches(store: ProductStore, now = Date.now()): number {
  const { start, end } = shanghaiDayWindow(now);
  const row = store.db
    .prepare('SELECT COUNT(*) AS n FROM capability_calls WHERE name IN (?, ?) AND created_at >= ? AND created_at < ?')
    .get('web.search', PAGE_FALLBACK_CALL, start, end) as { n: number };
  return Number(row.n);
}

// The model is told to stop trying: a refused search records nothing, so only this keeps it from retrying.
const searchLimitReached = (dailyLimit: number) =>
  `今日联网搜索已达上限（${dailyLimit} 次）。今天不要再调用 web_search，请基于已有信息回答，` +
  '并告诉用户可以明天再查，或在设置 → 连接 → 联网搜索里调整上限。';

export function searchUsage(store: ProductStore): { today: number; dailyLimit: number } {
  return { today: todaySearches(store), dailyLimit: readSearchBudget(store).dailyLimit };
}

export class WebCapability implements WebCapabilityPort {
  constructor(
    private store: ProductStore,
    private tasks: TaskService,
    private bots: BotService,
    private capabilities: BotCapabilityService,
    private fetcher: typeof fetchPublicPage = fetchPublicPage,
    private searchProvider?: SearchProvider,
    private pageReader?: PageReader
  ) {}

  /**
   * A refused or script-only page is read again through the user's search provider, within today's search limit.
   * Any failure there keeps what the direct read got: the fallback can only add to it.
   */
  private async readElsewhere(page: PublicPage, runId: string, signal?: AbortSignal): Promise<ReadPage> {
    const address = fallbackAddress(page);
    if (!address || !this.pageReader?.canReadPages() || signal?.aborted) return page;
    if (todaySearches(this.store) >= readSearchBudget(this.store).dailyLimit) return page;
    const callId = randomUUID();
    this.store.db
      .prepare('INSERT INTO capability_calls(id, run_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(callId, runId, PAGE_FALLBACK_CALL, 'started', new Date().toISOString());
    const finish = (status: 'failed' | 'succeeded') =>
      this.store.db.prepare('UPDATE capability_calls SET status = ? WHERE id = ?').run(status, callId);
    try {
      const read = await this.pageReader.readPage(address, signal);
      finish('succeeded');
      const text = cutPageText(read.text);
      return { ...page, status: 200, contentType: 'text/markdown', title: read.title, ...text, readBy: 'deepseek' };
    } catch {
      // The reason (a rejected key, an empty balance) is kept by the provider for settings.
      finish('failed');
      return page;
    }
  }

  async invoke(
    name: 'web.fetch' | 'web.search',
    args: unknown,
    runId: string,
    signal?: AbortSignal
  ): Promise<CapabilityResult> {
    if (name !== 'web.fetch' && name !== 'web.search') return unavailable();
    if (signal?.aborted) return unavailable();

    let task;
    try {
      task = this.tasks.get(runId);
    } catch {
      return unavailable();
    }
    if (!task || task.cancellationPending || task.status === 'cancelled') {
      return unavailable();
    }

    if (!task.capabilities?.web) return unavailable();
    const botCaps = this.capabilities.get(task.botId);
    if (!botCaps.web) return unavailable();

    const limit = name === 'web.fetch' ? 8 : 4;
    const row = this.store.db
      .prepare(
        'SELECT COUNT(*) as count FROM capability_calls WHERE run_id = ? AND name = ?'
      )
      .get(runId, name) as { count: number } | undefined;
    const count = Number(row?.count ?? 0);
    // Said to the model, so it answers with what it has instead of trying again until the request limit.
    if (count >= limit) throw new AppError(name === 'web.fetch' ? fetchLimitReached(limit) : searchLimitPerTask(limit), 429);
    if (name === 'web.search') {
      // Refused before anything is recorded: a search that never reaches a provider must not use up today's limit.
      if (!this.searchProvider || this.searchProvider.available?.() === false) return unavailable();
      const { dailyLimit } = readSearchBudget(this.store);
      // The count above and the insert below run synchronously on one host, so the check cannot be raced.
      if (todaySearches(this.store) >= dailyLimit) throw new AppError(searchLimitReached(dailyLimit), 429);
    }

    const callId = randomUUID();
    const now = new Date().toISOString();
    this.store.db
      .prepare(
        'INSERT INTO capability_calls(id, run_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(callId, runId, name, 'started', now);

    if (name === 'web.fetch') {
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }
      const url = (args as { url?: unknown }).url;
      if (typeof url !== 'string' || !url || url.length > PAGE_URL_CHARACTERS) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }

      let page;
      try {
        // The system proxy is offered only for names DNS answered with fake IPs; see fetchPublicPage.
        page = await this.readElsewhere(await this.fetcher(url, { signal, proxy: modelProxy() }), runId, signal);
      } catch (error) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        throw new AppError(`${PAGE_READ_FAILED}${readableFetchError(error)}`, 502);
      }

      const readable = page.status >= 200 && page.status < 300 && page.status !== 204
        && !!page.text.trim() && !scriptShell(page) && !signal?.aborted;
      this.store.db
        .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
        .run(readable ? 'succeeded' : 'failed', callId);
      if (!readable) {
        // Direct callers can inspect the failure, but an error page cannot substantiate a digest or delegated answer.
        return { value: { title: page.title, text: page.text, status: page.status }, evidenceRefs: [] };
      }
      const hash = createHash('sha256').update(page.text, 'utf8').digest('hex');
      const key = createHash('sha256')
        .update(`${task.taskId}:${page.finalUrl}:${hash}`)
        .digest('hex')
        .slice(0, 24);
      const evidenceId = `web_${key}`;

      const evidence: WebEvidence = {
        evidenceId,
        botId: task.botId,
        taskId: task.taskId,
        url,
        finalUrl: page.finalUrl,
        title: page.title,
        hash,
        excerpt: page.text.slice(0, 300),
        readAt: new Date().toISOString(),
        ...(page.readBy ? { readBy: page.readBy } : {}),
      };
      this.store.put('web-evidence', evidenceId, evidence);

      return {
        value: {
          evidenceId,
          finalUrl: page.finalUrl,
          title: page.title,
          text: page.text,
          truncated: page.truncated,
          ...(page.readBy ? { readBy: page.readBy } : {}),
        },
        evidenceRefs: [evidenceId],
      };
    }

    if (name === 'web.search') {
      if (!this.searchProvider || this.searchProvider.available?.() === false) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }
      const query = (args as { query?: unknown }).query;
      if (typeof query !== 'string' || !query.trim() || query.length > WEB_SEARCH_QUERY_MAX) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }

      let hits;
      let provider: string | undefined;
      try {
        hits = await this.searchProvider.search(query.trim(), { limit: 5, signal, onProvider: id => { provider = id; } });
      } catch (error) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        // Search services fail with fixed Chinese copy (never a key), which tells the user what to fix.
        if (error instanceof AppError) throw error;
        return unavailable();
      }

      this.store.db
        .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
        .run('succeeded', callId);

      return {
        value: { hits, ...(provider ? { provider } : {}) },
        evidenceRefs: [],
      };
    }

    return unavailable();
  }
}
