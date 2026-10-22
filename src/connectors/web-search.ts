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
type SearchProviderId = 'tavily' | 'brave' | 'deepseek';

const DEEPSEEK_NOTE =
  '与 DeepSeek 模型 API 同一个密钥，按成功次数计费；搜索词和直接读不了的网页地址会发送给 DeepSeek（带参数的链接不发送）';

/** What the settings form lists; none of these keys comes with Dailybot. */
export const SEARCH_PROVIDERS: readonly { id: SearchProviderId; name: string; keyUrl: string; note: string }[] = [
  { id: 'tavily', name: 'Tavily', keyUrl: 'https://app.tavily.com/', note: '为 AI 助手设计的搜索接口，有免费额度' },
  { id: 'brave', name: 'Brave Search', keyUrl: 'https://api-dashboard.search.brave.com/', note: '独立网页索引，有免费额度' },
  { id: 'deepseek', name: 'DeepSeek', keyUrl: 'https://platform.deepseek.com/api_keys', note: DEEPSEEK_NOTE },
];

// Status codes each provider uses; anything else that is not 2xx reads as temporarily unavailable.
const REJECTED_STATUS: Record<SearchProviderId, readonly number[]> = {
  tavily: [401, 403],
  // Brave answers a wrong subscription token with 422.
  brave: [401, 403, 422],
  deepseek: [401],
};
const QUOTA_STATUS: Record<SearchProviderId, readonly number[]> = {
  // Tavily: 432 plan limit, 433 pay-as-you-go limit.
  tavily: [429, 432, 433],
  brave: [429],
  // DeepSeek's 429 is its per-second rate limit, not a used-up quota, so it stays a temporary failure.
  deepseek: [],
};
const BALANCE_STATUS: Record<SearchProviderId, readonly number[]> = { tavily: [], brave: [], deepseek: [402] };
const DEEPSEEK_SEARCH_URL = 'https://api.deepseek.com/v1/tools/search';
const DEEPSEEK_FETCH_URL = 'https://api.deepseek.com/v1/tools/fetch';
const DEEPSEEK_QUERY_MAX = 128;
// DeepSeek reads the page itself, which takes longer than a search.
const PAGE_READ_TIMEOUT_MS = 30_000;
// The same bound as a direct read; DeepSeek's answer is otherwise unbounded.
const PAGE_ANSWER_MAX_BYTES = 2_000_000;
const UNAVAILABLE = '未连接搜索服务';
const OVERRIDDEN = '这台宿主用环境变量指定了搜索服务，设置里的密钥不会被使用';
const REJECTED_KEY = '搜索服务拒绝了这个密钥（密钥无效或已过期）';
const QUOTA = '搜索服务额度已用完，请稍后再试或在服务商处查看用量';
const BALANCE = '搜索服务账户余额不足，请在服务商处充值后再试';
const FAILED = '搜索服务暂时不可用';
// What the user must act on; these are kept for settings and reworded for the chat. Anything else is a plain failure.
const FIXABLE: readonly string[] = [REJECTED_KEY, QUOTA, BALANCE];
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
  const list = provider === 'brave'
    ? (isRecord(body) && isRecord(body.web) && Array.isArray(body.web.results) ? body.web.results : [])
    : (isRecord(body) && Array.isArray(body.results) ? body.results : []);
  return list.flatMap(item => {
    if (!isRecord(item)) return [];
    const snippet = provider === 'tavily'
      ? item.content
      : provider === 'brave'
        ? item.description
        // DeepSeek's `summary` is the longer text written for a model; `snippet` is for display.
        : str(item.summary) || item.snippet;
    const found = hit(item.title, item.url, snippet);
    return found ? [found] : [];
  });
}

/** The body as text, stopping as soon as it passes `maxBytes` rather than after downloading all of it. */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw new AppError(FAILED, 502);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const bearer = (key: string, body: unknown): RequestInit => ({
  method: 'POST',
  headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

function request(provider: SearchProviderId, key: string, query: string, limit: number): [string, RequestInit] {
  if (provider === 'tavily') return ['https://api.tavily.com/search', bearer(key, { query, max_results: limit })];
  if (provider === 'deepseek') {
    return [DEEPSEEK_SEARCH_URL, bearer(key, { query: query.slice(0, DEEPSEEK_QUERY_MAX), count: limit })];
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
    return this.withKey((provider, key) => this.query(provider, key, query, options.limit, options.signal));
  }

  /** Only DeepSeek reads pages, and only when its key is the one in use. */
  canReadPages(): boolean {
    return !this.overridden && this.current === 'deepseek';
  }

  /** DeepSeek Fetch: the page as Markdown. The caller has already checked that the address is public. */
  async readPage(url: string, signal?: AbortSignal): Promise<{ title: string; text: string }> {
    if (!this.canReadPages()) throw new AppError(UNAVAILABLE, 502);
    return this.withKey(async (provider, key) => {
      // The key may have been replaced since the check above; only a DeepSeek key may be sent to DeepSeek.
      if (provider !== 'deepseek') throw new AppError(UNAVAILABLE, 502);
      const fetchRequest: [string, RequestInit] = [DEEPSEEK_FETCH_URL, bearer(key, { url })];
      const response = await this.send(provider, fetchRequest, PAGE_READ_TIMEOUT_MS, signal);
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('application/json')) throw new AppError(FAILED, 502);
      let body: unknown;
      try {
        body = JSON.parse(await readCapped(response, PAGE_ANSWER_MAX_BYTES));
      } catch {
        throw new AppError(FAILED, 502);
      }
      const text = isRecord(body) ? str(body.content) : '';
      if (!text.trim()) throw new AppError(FAILED, 502);
      return { title: isRecord(body) ? plain(body.title, TITLE_MAX) : '', text };
    });
  }

  /** Runs one call on the connected key, keeping a problem the user must fix for settings until a call works. */
  private async withKey<T>(call: (provider: SearchProviderId, key: string) => Promise<T>): Promise<T> {
    const provider = this.current;
    const stored = provider ? await this.secrets.read(provider) : undefined;
    if (!provider || stored?.type !== 'api_key' || !stored.key) throw new Error(UNAVAILABLE);
    const generation = this.generation;
    try {
      const result = await call(provider, stored.key);
      if (generation === this.generation) this.problem = undefined;
      return result;
    } catch (error) {
      // Only what the user must act on is kept and reworded; a network blip stays a plain failure.
      if (!(error instanceof AppError) || !FIXABLE.includes(error.message)) throw error;
      if (generation === this.generation) this.problem = error.message;
      throw new AppError(`${error.message}${error.message === REJECTED_KEY ? FIX_KEY : FIX_QUOTA}`, error.statusCode);
    }
  }

  private async query(
    provider: SearchProviderId,
    key: string,
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SearchHit[]> {
    const response = await this.send(provider, request(provider, key, query, limit), SEARCH_TIMEOUT_MS, signal);
    try {
      return parseHits(provider, await response.json()).slice(0, limit);
    } catch {
      throw new AppError(FAILED, 502);
    }
  }

  /** One request; a status the user can act on becomes its own message, every other failure the generic one. */
  private async send(
    provider: SearchProviderId,
    [url, init]: [string, RequestInit],
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await this.fetcher(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch {
      throw new AppError(FAILED, 502);
    }
    if (REJECTED_STATUS[provider].includes(response.status)) throw new AppError(REJECTED_KEY, 400);
    if (QUOTA_STATUS[provider].includes(response.status)) throw new AppError(QUOTA, 429);
    if (BALANCE_STATUS[provider].includes(response.status)) throw new AppError(BALANCE, 402);
    if (!response.ok) throw new AppError(FAILED, 502);
    return response;
  }
}
