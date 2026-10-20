import { createHash, randomUUID } from 'node:crypto';
import type { CapabilityResult } from '../contracts/work.js';
import { unavailable } from '../evidence/service.js';
import type { ProductStore } from '../storage/product-store.js';
import type { TaskService } from '../tasks/service.js';
import type { BotService } from '../bots/service.js';
import type { BotCapabilityService } from '../bots/capabilities.js';
import { fetchPublicPage } from '../connectors/web-fetch.js';
import type { SearchProvider } from '../connectors/search.js';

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
}

export interface WebCapabilityPort {
  invoke(
    name: 'web.fetch' | 'web.search',
    args: unknown,
    runId: string,
    signal?: AbortSignal
  ): Promise<CapabilityResult>;
}

export class WebCapability implements WebCapabilityPort {
  constructor(
    private store: ProductStore,
    private tasks: TaskService,
    private bots: BotService,
    private capabilities: BotCapabilityService,
    private fetcher: typeof fetchPublicPage = fetchPublicPage,
    private searchProvider?: SearchProvider
  ) {}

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
    if (count >= limit) return unavailable();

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
      if (typeof url !== 'string' || !url || url.length > 2000) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }

      let page;
      try {
        page = await this.fetcher(url, { signal });
      } catch {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }

      this.store.db
        .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
        .run('succeeded', callId);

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
      };
      this.store.put('web-evidence', evidenceId, evidence);

      return {
        value: {
          evidenceId,
          finalUrl: page.finalUrl,
          title: page.title,
          text: page.text,
          truncated: page.truncated,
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
      if (typeof query !== 'string' || !query.trim() || query.length > 200) {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }

      let hits;
      try {
        hits = await this.searchProvider.search(query.trim(), { limit: 5, signal });
      } catch {
        this.store.db
          .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
          .run('failed', callId);
        return unavailable();
      }

      this.store.db
        .prepare('UPDATE capability_calls SET status = ? WHERE id = ?')
        .run('succeeded', callId);

      return {
        value: { hits },
        evidenceRefs: [],
      };
    }

    return unavailable();
  }
}
