/** A personal chat can narrow its connector tools to a single already granted resource, for one message. */
export interface AppSource {
  connectorId: string;
  resource: string;
  /** The connection the user chose, not a provider credential or account identifier. */
  revision: number;
}

export const APP_ID_LIMIT = 80;
export const APP_RESOURCE_LIMIT = 200;
export const MAX_GRANTED_RESOURCES = 50;

/** Official WeCom robot sessions are destinations. The separate group-history plugin uses a different identity. */
export function sendOnly(connectorId: string, resource: string): boolean {
  return connectorId === 'wecom' && resource.startsWith('chat:');
}

export function isAppSource(value: unknown): value is AppSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { connectorId, resource, revision } = value as Partial<AppSource>;
  return typeof connectorId === 'string' && connectorId.length > 0 && connectorId.length <= APP_ID_LIMIT
    && typeof resource === 'string' && resource.length > 0 && resource.length <= APP_RESOURCE_LIMIT
    && typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0;
}

export function sameAppSource(a?: AppSource | null, b?: AppSource | null): boolean {
  if (!a || !b) return a === b;
  return a.connectorId === b.connectorId && a.resource === b.resource && a.revision === b.revision;
}
