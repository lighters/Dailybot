import { AppError } from '../../contracts/domain.js';
import type { FileCredentials } from '../../models/credentials.js';
import type { ProductStore } from '../../storage/product-store.js';
import {
  ConnectorError,
  type ConnectorAccount,
  type ConnectorManifest,
  type ConnectorPlugin,
  type ConnectorResource,
  type ConnectorWriteHttp,
} from './contract.js';
import { createConnectorHttp, type ConnectorFetch } from './http.js';

export const CONNECTOR_CREDENTIALS_FILE = 'connector-credentials.json';
export const CONNECTOR_INSTALL = 'connector-install';
export const CONNECTOR_GRANT = 'connector-grant';
/** How many resource pages a grant check reads before giving up on finding a repository. */
const GRANT_CHECK_PAGES = 10;
const MAX_GRANTED_RESOURCES = 50;

export interface ConnectorInstall {
  connectorId: string;
  account: ConnectorAccount;
  status: 'connected' | 'needs_reauth';
  manifestVersion: number;
  installedAt: string;
  updatedAt: string;
}

export interface ConnectorGrant {
  botId: string;
  connectorId: string;
  resources: string[];
  updatedAt: string;
}

export interface ConnectorCatalogEntry {
  id: string;
  name: string;
  description: string;
  fields: ConnectorManifest['auth']['fields'];
  tokenUrl: string;
  scopesHint: string;
  resourceLabel: string;
  install?: Pick<ConnectorInstall, 'account' | 'status' | 'installedAt'>;
}

const grantId = (botId: string, connectorId: string) => `${botId}:${connectorId}`;

/** What a newly admitted task may use; frozen like capabilities so later edits do not widen a running task. */
export function frozenConnectorGrants(store: ProductStore, botId: string): { connectorId: string; resources: string[] }[] {
  return store
    .listWhere<ConnectorGrant>(CONNECTOR_GRANT, { botId })
    .filter(grant => grant.resources.length > 0)
    .filter(grant => store.get<ConnectorInstall>(CONNECTOR_INSTALL, grant.connectorId)?.status === 'connected')
    .map(grant => ({ connectorId: grant.connectorId, resources: [...grant.resources] }));
}

function toAppError(error: unknown): never {
  if (error instanceof ConnectorError) {
    throw new AppError(error.message, error.kind === 'needs_reauth' ? 401 : error.kind === 'unavailable' ? 502 : 400);
  }
  throw error;
}

/** Installs, tokens and per-Bot grants for the built-in connector plugins. Tokens never leave this service. */
export class ConnectorService {
  private plugins: Map<string, ConnectorPlugin>;

  constructor(
    private store: ProductStore,
    private secrets: FileCredentials,
    plugins: readonly ConnectorPlugin[],
    private fetcher: ConnectorFetch
  ) {
    this.plugins = new Map(plugins.map(plugin => [plugin.manifest.id, plugin]));
  }

  plugin(id: string): ConnectorPlugin {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new AppError('没有这个连接器', 404);
    return plugin;
  }

  installed(id: string): ConnectorInstall | undefined {
    return this.store.get<ConnectorInstall>(CONNECTOR_INSTALL, id);
  }

  catalog(): ConnectorCatalogEntry[] {
    return [...this.plugins.values()].map(({ manifest }) => {
      const install = this.installed(manifest.id);
      return {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        fields: manifest.auth.fields,
        tokenUrl: manifest.auth.tokenUrl,
        scopesHint: manifest.auth.scopesHint,
        resourceLabel: manifest.resource.label,
        ...(install ? { install: { account: install.account, status: install.status, installedAt: install.installedAt } } : {}),
      };
    });
  }

  /** Checks the token with the service first; nothing is saved unless it is accepted. */
  async install(id: string, fields: Record<string, unknown>): Promise<ConnectorAccount> {
    const plugin = this.plugin(id);
    const raw = fields[plugin.manifest.auth.tokenField];
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (!token) throw new AppError('请填写令牌');
    const account = await plugin.verify(createConnectorHttp(plugin.manifest, token, this.fetcher)).catch(toAppError);
    await this.secrets.modify(id, async () => ({ type: 'api_key', key: token }));
    const now = new Date().toISOString();
    const previous = this.installed(id);
    // Grants were checked against the old account's access; a different account starts with none.
    if (previous && previous.account.login !== account.login) this.removeGrants(id);
    const install: ConnectorInstall = {
      connectorId: id,
      account,
      status: 'connected',
      manifestVersion: plugin.manifest.version,
      installedAt: previous?.installedAt ?? now,
      updatedAt: now,
    };
    this.store.put(CONNECTOR_INSTALL, id, install);
    return account;
  }

  async uninstall(id: string): Promise<void> {
    this.plugin(id);
    await this.secrets.delete(id);
    this.store.transaction(() => {
      this.store.remove(CONNECTOR_INSTALL, id);
      this.removeGrants(id);
    });
  }

  private removeGrants(id: string): void {
    for (const grant of this.store.list<ConnectorGrant>(CONNECTOR_GRANT).filter(g => g.connectorId === id)) {
      this.store.remove(CONNECTOR_GRANT, grantId(grant.botId, id));
    }
  }

  /** Still granted right now: a running task may use less than it was admitted with, never more. */
  grantedNow(botId: string, id: string, repo: string): boolean {
    return frozenConnectorGrants(this.store, botId).some(g => g.connectorId === id && g.resources.includes(repo));
  }

  markNeedsReauth(id: string): void {
    const install = this.installed(id);
    if (!install || install.status === 'needs_reauth') return;
    const next: ConnectorInstall = { ...install, status: 'needs_reauth', updatedAt: new Date().toISOString() };
    this.store.put(CONNECTOR_INSTALL, id, next);
  }

  /** The framework's http client for an installed connector; plugin code receives it but never the token. */
  async http(id: string): Promise<ConnectorWriteHttp> {
    const plugin = this.plugin(id);
    const install = this.installed(id);
    const credential = await this.secrets.read(id);
    const token = credential?.type === 'api_key' ? credential.key : undefined;
    if (!install || install.status !== 'connected' || !token) {
      throw new ConnectorError('needs_reauth', `${plugin.manifest.name} 未连接或令牌已失效，请在设置 → 连接里重新填写`);
    }
    return createConnectorHttp(plugin.manifest, token, this.fetcher);
  }

  async resources(id: string, page: number): Promise<{ items: ConnectorResource[]; hasMore: boolean }> {
    const plugin = this.plugin(id);
    const http = await this.http(id).catch(toAppError);
    return plugin.listResources(http, page).catch(error => this.fail(id, error));
  }

  grant(botId: string, id: string): string[] {
    this.plugin(id);
    return this.store.get<ConnectorGrant>(CONNECTOR_GRANT, grantId(botId, id))?.resources ?? [];
  }

  /** Only repositories the token can actually see may be granted; an empty list revokes access. */
  async setGrant(botId: string, id: string, resources: readonly string[]): Promise<string[]> {
    const plugin = this.plugin(id);
    const wanted = [...new Set(resources)];
    if (wanted.length > MAX_GRANTED_RESOURCES) throw new AppError(`最多选择 ${MAX_GRANTED_RESOURCES} 个${plugin.manifest.resource.label}`);
    if (wanted.length) {
      const http = await this.http(id).catch(toAppError);
      const missing = new Set(wanted);
      for (let page = 1; page <= GRANT_CHECK_PAGES && missing.size; page++) {
        const result = await plugin.listResources(http, page).catch(error => this.fail(id, error));
        for (const item of result.items) missing.delete(item.id);
        if (!result.hasMore) break;
      }
      if (missing.size) throw new AppError(`令牌访问不到：${[...missing].join('、')}`);
    }
    const grant: ConnectorGrant = { botId, connectorId: id, resources: wanted, updatedAt: new Date().toISOString() };
    this.store.put(CONNECTOR_GRANT, grantId(botId, id), grant);
    return wanted;
  }

  /** A 401 at any point means the saved token no longer works: record it so nothing keeps using it. */
  fail(id: string, error: unknown): never {
    if (error instanceof ConnectorError && error.kind === 'needs_reauth') this.markNeedsReauth(id);
    return toAppError(error);
  }
}
