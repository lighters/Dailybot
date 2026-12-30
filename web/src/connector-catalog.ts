import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import type { ConnectorResource } from '../../src/connectors/framework/contract';
import { api, ApiError } from './api';

export interface ConnectorCatalog {
  connectors: ConnectorCatalogEntry[];
  grants: Record<string, GrantedResources>;
  guestReader?: true;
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

/** A 401 asks for credentials. A missing permission, a stale grant or an outage can be retried in the picker. */
export function grantRecovery(errors: (Error | undefined)[], reload?: () => void, reconnect?: () => void) {
  if (!reload || !errors.some(Boolean)) return;
  const expired = errors.some(error => error instanceof ApiError && error.status === 401);
  return expired && reconnect
    ? { expired, label: '重新连接', run: reconnect }
    : { expired, label: '刷新授权', run: reload };
}

export function checkResource(entry: ConnectorCatalogEntry, input: string) {
  return api<{ resource: ConnectorResource }>(
    `/api/connectors/${entry.id}/resources/check`, { input, expectedConnectionRevision: entry.install?.revision }, 'POST',
  );
}

export function saveGrant(botId: string, entry: ConnectorCatalogEntry, expected: string[], resources: string[]) {
  return api<GrantedResources>(
    `/api/bots/${botId}/connectors/${entry.id}`,
    { resources, expected, expectedConnectionRevision: entry.install?.revision },
    'PUT',
  );
}

export function serviceDomain(entry: ConnectorCatalogEntry) {
  if (entry.id !== 'feishu') return;
  return entry.fields.some(f => f.key === 'domain' && f.defaultValue === 'larksuite.com') ? 'larksuite.com' : 'feishu.cn';
}

export function appName(entry: ConnectorCatalogEntry): string {
  return entry.install && serviceDomain(entry) === 'larksuite.com' ? 'Lark' : entry.name;
}

export { grantTitle, sendOnly } from '../../src/contracts/app-source';
