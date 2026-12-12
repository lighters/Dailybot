import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { api } from './api';

export interface ConnectorCatalog {
  connectors: ConnectorCatalogEntry[];
  grants: Record<string, GrantedResources>;
}

export const EMPTY_GRANT: GrantedResources = { resources: [], titles: {}, writable: [] };

/** The host reads its local catalog and this bot's grants together. A group never inherits a member's grants. */
export async function loadCatalog(botId?: string): Promise<ConnectorCatalog> {
  if (botId) return api<ConnectorCatalog>(`/api/bots/${encodeURIComponent(botId)}/connectors`);
  const { connectors } = await api<Pick<ConnectorCatalog, 'connectors'>>('/api/connectors');
  return { connectors, grants: {} };
}

export function connectorUsable(entry: ConnectorCatalogEntry): boolean {
  return entry.install?.status === 'connected' && !entry.install.disconnectPending;
}

export function appName(entry: ConnectorCatalogEntry): string {
  if (entry.id === 'feishu' && entry.install && entry.fields.some(f => f.key === 'domain' && f.defaultValue === 'larksuite.com')) {
    return 'Lark';
  }
  return entry.name;
}

export { sendOnly } from '../../src/contracts/app-source';

/** A user-supplied name such as "constructor" must never resolve to an inherited property. */
export function grantTitle(titles: Readonly<Record<string, string>>, id: string): string {
  return Object.hasOwn(titles, id) ? titles[id] : id;
}
