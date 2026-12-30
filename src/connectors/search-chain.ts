import type { Credential } from '@earendil-works/pi-ai';
import { AppError } from '../contracts/domain.js';
import { isRecord } from './framework/contract.js';
import type { SearchHit, SearchProvider } from './search.js';
import { hit, type SearchFetch, type WebSearchService } from './web-search.js';

export type ChainProviderId = 'user' | 'minimax' | 'zhipu' | 'exa';
export interface SearchOutcome {
  state: 'ok' | 'failed';
  provider: ChainProviderId;
  at: string;
  reason?: 'rate_limit';
}

const BUILTIN_SEARCH_TIMEOUT_MS = 10_000;
/** A provider that just failed is skipped for a while, so one research turn does not wait on it again and again. */
const SEARCH_PROVIDER_COOLDOWN_MS = 600_000;
const ZHIPU_QUERY_MAX = 70;
const FAILED = '搜索服务暂时不可用';
// The model relays these to the user, so each says what is wrong and what the user can do.
const UNREACHABLE =
  '现在无法联网搜索：没有连接 MiniMax 或智谱模型账号，Exa 公共搜索也连不上。' +
  '可以在设置 → 连接里连接 MiniMax 或智谱模型账号，或者确认这台电脑能访问外网。';
const ALL_FAILED = '搜索服务暂时都不可用，请稍后再试。';
const EXA_LIMIT = 'Exa 公共搜索已限流，请稍后再试。也可以在设置 → 联网搜索里连接其他搜索服务。';
// WebSearchService's status codes for a rejected key, an exhausted quota and an empty balance.
const USER_FIXABLE: readonly number[] = [400, 402, 429];

const NAMES: Record<Exclude<ChainProviderId, 'user'>, string> = {
  minimax: 'MiniMax（已连接的模型账号）',
  zhipu: '智谱（已连接的模型账号）',
  exa: 'Exa 公共搜索（免费，境外服务，需要能访问外网）',
};

// Each model account searches on its own vendor's host; the first connected one in this order is used.
const MINIMAX_ACCOUNTS = [
  { credential: 'minimax-cn', url: 'https://api.minimaxi.com/v1/coding_plan/search' },
  { credential: 'minimax', url: 'https://api.minimax.io/v1/coding_plan/search' },
] as const;
const ZHIPU_ACCOUNTS = [
  { credential: 'zai-coding-cn', url: 'https://open.bigmodel.cn/api/paas/v4/web_search' },
  { credential: 'zai', url: 'https://api.z.ai/api/paas/v4/web_search' },
] as const;
const EXA_URL = 'https://mcp.exa.ai/mcp';

interface Account {
  url: string;
  token: string;
}

function tokenOf(credential: Credential | undefined): string | undefined {
  if (!credential) return undefined;
  const token = credential.type === 'api_key' ? credential.key : credential.access;
  return token ? token : undefined;
}

/** The provider failed; the message is fixed so no key or vendor text reaches the model, logs or status. */
class ProviderFailure extends Error {
  constructor() {
    super(FAILED);
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new ProviderFailure();
  try {
    return await response.json();
  } catch {
    throw new ProviderFailure();
  }
}

function parseMiniMax(body: unknown): SearchHit[] {
  if (!isRecord(body)) throw new ProviderFailure();
  const status = isRecord(body.base_resp) ? body.base_resp.status_code : undefined;
  if (status !== 0) throw new ProviderFailure();
  const list = Array.isArray(body.organic) ? body.organic : [];
  return list.flatMap(item => {
    const found = isRecord(item) ? hit(item.title, item.link, item.snippet) : undefined;
    return found ? [found] : [];
  });
}

function parseZhipu(body: unknown): SearchHit[] {
  if (!isRecord(body) || !Array.isArray(body.search_result)) throw new ProviderFailure();
  return body.search_result.flatMap(item => {
    const found = isRecord(item) ? hit(item.title, item.link, item.content) : undefined;
    return found ? [found] : [];
  });
}

/** Exa answers MCP over SSE or plain JSON; its one text block lists records split by `---`. */
async function parseExa(response: Response): Promise<SearchHit[]> {
  if (response.status === 429) throw new AppError(EXA_LIMIT, 429);
  if (!response.ok) throw new ProviderFailure();
  const raw = await response.text();
  const dataLine = raw.split('\n').find(line => line.startsWith('data:'));
  let message: unknown;
  try {
    message = JSON.parse(dataLine ? dataLine.slice('data:'.length) : raw);
  } catch {
    throw new ProviderFailure();
  }
  const result = isRecord(message) && isRecord(message.result) ? message.result : undefined;
  // The public MCP endpoint also signals throttling inside a successful SSE response.
  if (isRecord(result?._meta) && result._meta['ai.exa/rateLimited'] === true) throw new AppError(EXA_LIMIT, 429);
  if (!result || result.isError === true || !Array.isArray(result.content)) throw new ProviderFailure();
  const text = result.content
    .map(part => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
    .join('\n');
  return text.split(/\n---\n/u).flatMap(record => {
    const title = /^Title: (.*)$/mu.exec(record)?.[1];
    const url = /^URL: (.*)$/mu.exec(record)?.[1];
    const body = record.split(/^Highlights:\s*$/mu)[1] ?? record.split(/^Text:\s*$/mu)[1] ?? '';
    const found = hit(title, url?.trim(), body);
    return found ? [found] : [];
  });
}

/**
 * The search behind `web_search` when the host has no fixed provider: the user's own key first, then the search that
 * comes with a connected model account, then Exa's free public service. Credentials are Dailybot's own and are read
 * for each search, so connecting or disconnecting a model takes effect without a restart.
 */
export class SearchChain implements SearchProvider {
  readonly id = 'chain';
  private readonly fetcher: SearchFetch;
  private readonly now: () => number;
  private readonly failures = new Map<ChainProviderId, { at: number; reason?: SearchOutcome['reason'] }>();
  private outcome: SearchOutcome | undefined;
  private userRevision = 0;

  constructor(
    private readonly deps: {
      user: Pick<WebSearchService, 'available' | 'search' | 'describe' | 'revision'>;
      credentials: { read(provider: string): Promise<Credential | undefined> };
      fetch?: SearchFetch;
      now?: () => number;
    }
  ) {
    this.fetcher = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
    this.userRevision = deps.user.revision();
  }

  available(): boolean {
    return true;
  }

  lastOutcome(): SearchOutcome | undefined {
    this.syncUser();
    return this.outcome;
  }

  /** Providers skipped right now because they failed recently, in chain order. */
  failing(): ChainProviderId[] {
    this.syncUser();
    const order: ChainProviderId[] = ['user', 'minimax', 'zhipu', 'exa'];
    return order.filter(provider => this.coolingDown(provider));
  }

  async active(): Promise<{ provider: ChainProviderId; name: string }> {
    this.syncUser();
    for (const provider of await this.usable()) {
      if (this.coolingDown(provider)) continue;
      if (provider !== 'user') return { provider, name: NAMES[provider] };
      const current = this.deps.user.describe().current;
      return { provider, name: `${current?.name ?? '搜索服务'}（你填写的密钥）` };
    }
    return { provider: 'exa', name: NAMES.exa };
  }

  async search(query: string, options: Parameters<SearchProvider['search']>[1]): Promise<SearchHit[]> {
    this.syncUser();
    const usable = await this.usable();
    this.syncUser();
    // The user's own key problem (rejected or out of quota) is the one thing the user can fix, so it wins over the
    // generic message when nothing else answers either.
    let userProblem: AppError | undefined;
    for (const provider of usable) {
      if (this.coolingDown(provider)) continue;
      const revision = this.deps.user.revision();
      const source = provider === 'user' ? this.deps.user.describe().current?.provider : provider;
      try {
        const hits = await this.run(provider, query, options);
        if (provider !== 'user' || this.deps.user.revision() === revision) this.record('ok', provider);
        // This request's provider, independent of searches running in other conversations.
        if (source) options.onProvider?.(source);
        return hits.slice(0, options.limit);
      } catch (error) {
        if (options.signal?.aborted) throw new AppError(FAILED, 502);
        // The key was replaced while this search ran: its failure says nothing about the new key.
        if (provider === 'user' && this.deps.user.revision() !== revision) continue;
        if (provider === 'user' && error instanceof AppError && USER_FIXABLE.includes(error.statusCode)) {
          userProblem = error;
        }
        const reason = provider === 'exa' && error instanceof AppError && error.statusCode === 429 ? 'rate_limit' : undefined;
        this.record('failed', provider, reason);
      }
    }
    if (userProblem) throw userProblem;
    if (this.failures.get('exa')?.reason === 'rate_limit') throw new AppError(EXA_LIMIT, 429, 'exa_rate_limit');
    throw new AppError(usable.length === 1 ? UNREACHABLE : ALL_FAILED, 502);
  }

  /** A new or removed key starts clean: the old key's failure and cooldown say nothing about it. */
  private syncUser(): void {
    const revision = this.deps.user.revision();
    if (revision === this.userRevision) return;
    this.userRevision = revision;
    this.failures.delete('user');
    this.outcome = undefined;
  }

  private record(state: SearchOutcome['state'], provider: ChainProviderId, reason?: SearchOutcome['reason']): void {
    const at = this.now();
    if (state === 'failed') this.failures.set(provider, { at, reason });
    else this.failures.delete(provider);
    this.outcome = { state, provider, at: new Date(at).toISOString(), ...(reason ? { reason } : {}) };
  }

  private coolingDown(provider: ChainProviderId): boolean {
    const at = this.failures.get(provider)?.at;
    return at !== undefined && this.now() - at < SEARCH_PROVIDER_COOLDOWN_MS;
  }

  private async account(
    candidates: readonly { credential: string; url: string }[]
  ): Promise<Account | undefined> {
    for (const candidate of candidates) {
      let credential: Credential | undefined;
      try {
        credential = await this.deps.credentials.read(candidate.credential);
      } catch {
        // An unreadable store is reported by the model panel; for search it simply means no model account.
        return undefined;
      }
      const token = tokenOf(credential);
      if (token) return { url: candidate.url, token };
    }
    return undefined;
  }

  private async usable(): Promise<ChainProviderId[]> {
    const order: ChainProviderId[] = [];
    if (this.deps.user.available()) order.push('user');
    if (await this.account(MINIMAX_ACCOUNTS)) order.push('minimax');
    if (await this.account(ZHIPU_ACCOUNTS)) order.push('zhipu');
    order.push('exa');
    return order;
  }

  private signal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(BUILTIN_SEARCH_TIMEOUT_MS);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  private async post(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal) {
    try {
      return await this.fetcher(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: this.signal(signal),
      });
    } catch {
      throw new ProviderFailure();
    }
  }

  private async run(
    provider: ChainProviderId,
    query: string,
    options: { limit: number; signal?: AbortSignal }
  ): Promise<SearchHit[]> {
    if (provider === 'user') return this.deps.user.search(query, options);
    if (provider === 'exa') {
      const response = await this.post(
        EXA_URL,
        { accept: 'application/json, text/event-stream' },
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'web_search_exa', arguments: { query, numResults: options.limit } },
        },
        options.signal
      );
      return parseExa(response);
    }
    const account = await this.account(provider === 'minimax' ? MINIMAX_ACCOUNTS : ZHIPU_ACCOUNTS);
    if (!account) throw new ProviderFailure();
    const auth = { authorization: `Bearer ${account.token}` };
    if (provider === 'minimax') {
      return parseMiniMax(await readJson(await this.post(account.url, auth, { q: query }, options.signal)));
    }
    const body = {
      search_query: query.slice(0, ZHIPU_QUERY_MAX),
      search_engine: 'search_std',
      search_intent: false,
      count: options.limit,
    };
    return parseZhipu(await readJson(await this.post(account.url, auth, body, options.signal)));
  }
}
