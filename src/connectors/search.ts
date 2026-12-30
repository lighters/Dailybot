export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchProvider {
  readonly id: string;
  /** A provider that can be connected and disconnected while the host runs says whether it is usable now. */
  available?(): boolean;
  search(
    query: string,
    options: { limit: number; signal?: AbortSignal; onProvider?: (provider: string) => void }
  ): Promise<SearchHit[]>;
}

export class FauxSearchProvider implements SearchProvider {
  readonly id = 'faux';

  constructor(
    private fixtures: Record<string, SearchHit[]> = {}
  ) {}

  async search(
    query: string,
    options: { limit: number; signal?: AbortSignal }
  ): Promise<SearchHit[]> {
    if (options.signal?.aborted) {
      throw new Error('搜索请求已取消');
    }
    const normalized = query.trim().toLowerCase();
    const hits: SearchHit[] = [];

    for (const [key, list] of Object.entries(this.fixtures)) {
      if (
        key.toLowerCase().includes(normalized) ||
        normalized.includes(key.toLowerCase())
      ) {
        hits.push(...list);
      }
    }

    return hits.slice(0, options.limit);
  }
}

export function searchProviderFromEnv(
  env: NodeJS.ProcessEnv
): SearchProvider | undefined {
  const provider = env.DAILYBOT_SEARCH_PROVIDER?.trim();
  if (!provider) {
    return undefined;
  }
  if (provider === 'faux') {
    return new FauxSearchProvider();
  }
  throw new Error('未知搜索提供方');
}
