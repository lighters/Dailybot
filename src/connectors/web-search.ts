import { AppError, text } from '../contracts/domain.js';
import { FileCredentials } from '../models/credentials.js';
import type { SearchHit, SearchProvider } from './search.js';

export const SEARCH_CREDENTIALS_FILE = 'search-credentials.json';
const SEARCH_TIMEOUT_MS = 15_000;
/** The longest key the settings form and the API accept. */
export const SEARCH_KEY_MAX = 300;
const SNIPPET_MAX = 500;
const TITLE_MAX = 200;
// The same bound web_fetch accepts, so every hit can be read.
const URL_MAX = 2000;
/** One search spent when connecting, so a wrong key is caught on the form rather than in a chat. */
const VERIFY_QUERY = 'Dailybot';

export type SearchFetch = (input: string, init?: RequestInit) => Promise<Response>;
type SearchProviderId = 'tavily' | 'brave';

/** What the settings form lists; both have a free tier, and neither key comes with Dailybot. */
export const SEARCH_PROVIDERS: readonly { id: SearchProviderId; name: string; keyUrl: string; note: string }[] = [
  { id: 'tavily', name: 'Tavily', keyUrl: 'https://app.tavily.com/', note: '为 AI 助手设计的搜索接口，有免费额度' },
  { id: 'brave', name: 'Brave Search', keyUrl: 'https://api-dashboard.search.brave.com/', note: '独立网页索引，有免费额度' },
];

// Status codes each provider uses; anything else that is not 2xx reads as temporarily unavailable.
const REJECTED_STATUS: Record<SearchProviderId, readonly number[]> = {
  tavily: [401, 403],
  // Brave answers a wrong subscription token with 422.
  brave: [401, 403, 422],
};
const QUOTA_STATUS: Record<SearchProviderId, readonly number[]> = {
  // Tavily: 432 plan limit, 433 pay-as-you-go limit.
  tavily: [429, 432, 433],
  brave: [429],
};
const UNAVAILABLE = '未连接搜索服务';
const OVERRIDDEN = '这台宿主用环境变量指定了搜索服务，设置里的密钥不会被使用';
const REJECTED_KEY = '搜索服务拒绝了这个密钥（密钥无效或已过期）';
const QUOTA = '搜索服务额度已用完，请稍后再试或在服务商处查看用量';
const FAILED = '搜索服务暂时不可用';
// Said in a chat, where the user did not just type the key: point to where it is fixed.
const FIX_KEY = '。请在设置 → 连接 → 联网搜索里更换密钥';
const FIX_QUOTA = '。也可以在设置 → 连接 → 联网搜索里换一个搜索服务';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

// Brave marks the matched words with <strong>; results are text for the model, never markup.
function plain(value: unknown, max: number): string {
  const text = str(value).replace(/<[^>]*>/gu, '').replace(/&(amp|lt|gt|quot|#39|nbsp);/gu, (_, name: string) => ENTITIES[name]);
  return text.replace(/\s+/gu, ' ').trim().slice(0, max);
}

export function hit(title: unknown, url: unknown, snippet: unknown): SearchHit | undefined {
  const link = str(url);
  if (!/^https?:\/\//u.test(link) || link.length > URL_MAX) return undefined;
  return { title: plain(title, TITLE_MAX) || link, url: link, snippet: plain(snippet, SNIPPET_MAX) };
}

/** A search provider's answer, narrowed at the boundary: only http(s) links, text fields only. */
function parseHits(provider: SearchProviderId, body: unknown): SearchHit[] {
  const list = provider === 'tavily'
    ? (isRecord(body) && Array.isArray(body.results) ? body.results : [])
    : (isRecord(body) && isRecord(body.web) && Array.isArray(body.web.results) ? body.web.results : []);
  return list.flatMap(item => {
    if (!isRecord(item)) return [];
    const found = provider === 'tavily' ? hit(item.title, item.url, item.content) : hit(item.title, item.url, item.description);
    return found ? [found] : [];
  });
}

function request(provider: SearchProviderId, key: string, query: string, limit: number): [string, RequestInit] {
  if (provider === 'tavily') {
    return ['https://api.tavily.com/search', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, max_results: limit }),
    }];
  }
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`;
  return [url, { method: 'GET', headers: { 'x-subscription-token': key, accept: 'application/json' } }];
}

/**
 * The real web search behind `web_search`: the user's own key for one provider, read from a private file for each
 * search, so connecting or disconnecting takes effect without a restart. The key never leaves the request header.
 */
export class WebSearchService implements SearchProvider {
  private readonly secrets: FileCredentials;
  private current: SearchProviderId | undefined;
  // The last search's key or quota problem, shown beside "已连接" until a search works again. Kept in memory: after
  // a restart the next search finds it again.
  private problem: string | undefined;
  // Bumped by connect and disconnect, so a search still running on the old key cannot mark the new one.
  private generation = 0;
  // Connect and disconnect touch several entries of one file; running them one at a time keeps it consistent.
  private changes: Promise<unknown> = Promise.resolve();

  /** `overridden`: the host was started with another provider (DAILYBOT_SEARCH_PROVIDER), so a key here is unused. */
  constructor(path: string, private readonly fetcher: SearchFetch = fetch, private readonly overridden = false) {
    this.secrets = new FileCredentials(path, '搜索服务凭据无法读取');
  }

  private serial<T>(change: () => Promise<T>): Promise<T> {
    const next = this.changes.then(change);
    this.changes = next.catch(() => undefined);
    return next;
  }

  get id(): string {
    return this.current ?? 'unconfigured';
  }

  available(): boolean {
    return this.current !== undefined;
  }

  /** Changes whenever the key is connected or removed, so callers can drop what they learned about the old one. */
  revision(): number {
    return this.generation;
  }

  /** Reads which provider is connected; called once at startup. */
  async load(): Promise<void> {
    const stored = await this.secrets.list();
    this.current = SEARCH_PROVIDERS.find(p => stored.some(s => s.providerId === p.id))?.id;
  }

  describe() {
    const provider = SEARCH_PROVIDERS.find(p => p.id === this.current);
    return {
      providers: SEARCH_PROVIDERS,
      current: provider ? { provider: provider.id, name: provider.name } : null,
      overridden: this.overridden,
      ...(provider && this.problem ? { problem: this.problem } : {}),
    };
  }

  connect(provider: string, rawKey: string): Promise<void> {
    if (this.overridden) return Promise.reject(new AppError(OVERRIDDEN, 409));
    const chosen = SEARCH_PROVIDERS.find(p => p.id === provider);
    if (!chosen) return Promise.reject(new AppError('不支持的搜索服务'));
    const key = text(rawKey, '密钥', SEARCH_KEY_MAX);
    return this.serial(async () => {
      await this.query(chosen.id, key, VERIFY_QUERY, 1);
      // The new key is written first: a failure after this point leaves it usable, never no key at all.
      await this.secrets.modify(chosen.id, async () => ({ type: 'api_key', key }));
      this.current = chosen.id;
      this.problem = undefined;
      this.generation++;
      for (const other of SEARCH_PROVIDERS.filter(p => p.id !== chosen.id)) await this.secrets.delete(other.id);
    });
  }

  disconnect(): Promise<void> {
    return this.serial(async () => {
      this.current = undefined;
      this.problem = undefined;
      this.generation++;
      for (const provider of SEARCH_PROVIDERS) await this.secrets.delete(provider.id);
    });
  }

  async search(query: string, options: { limit: number; signal?: AbortSignal }): Promise<SearchHit[]> {
    const provider = this.current;
    const stored = provider ? await this.secrets.read(provider) : undefined;
    if (!provider || stored?.type !== 'api_key' || !stored.key) throw new Error(UNAVAILABLE);
    const generation = this.generation;
    try {
      const hits = await this.query(provider, stored.key, query, options.limit, options.signal);
      if (generation === this.generation) this.problem = undefined;
      return hits;
    } catch (error) {
      // Only what the user must act on is kept and reworded; a network blip stays a plain failure.
      if (!(error instanceof AppError) || (error.message !== REJECTED_KEY && error.message !== QUOTA)) throw error;
      if (generation === this.generation) this.problem = error.message;
      throw new AppError(`${error.message}${error.message === QUOTA ? FIX_QUOTA : FIX_KEY}`, error.statusCode);
    }
  }

  private async query(
    provider: SearchProviderId,
    key: string,
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SearchHit[]> {
    const [url, init] = request(provider, key, query, limit);
    const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
    let response: Response;
    try {
      response = await this.fetcher(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch {
      throw new AppError(FAILED, 502);
    }
    if (REJECTED_STATUS[provider].includes(response.status)) throw new AppError(REJECTED_KEY, 400);
    if (QUOTA_STATUS[provider].includes(response.status)) throw new AppError(QUOTA, 429);
    if (!response.ok) throw new AppError(FAILED, 502);
    try {
      return parseHits(provider, await response.json()).slice(0, limit);
    } catch {
      throw new AppError(FAILED, 502);
    }
  }
}
