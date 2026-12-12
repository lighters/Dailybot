/** A personal message or plan can narrow its connector tools to one already granted resource. */
export interface AppSource {
  connectorId: string;
  resource: string;
  /** The connection the user chose, not a provider credential or account identifier. */
  revision: number;
}

/** Comes from the host after verifying the grant. Titles are for display and never become model instructions. */
export interface AppSourceReceipt {
  service: string;
  title: string;
  wecomPage?: 'doc' | 'sheet';
}

/** Only the connector's fixed prefix selects a hint. Older grants without a title use a general prompt. */
export function wecomPageKind(id: string, resource: string, title?: string): AppSourceReceipt['wecomPage'] {
  if (id !== 'wecom' || !resource.startsWith('page:')) return;
  if (title?.startsWith('表格 · ')) return 'sheet';
  if (title?.startsWith('文档 · ')) return 'doc';
}

/** Matching titles remain selectable by a short, distinct part of the provider's id. No extra lookups. */
export function distinctTitles(entries: readonly { id: string; name: string }[]): Map<string, string> {
  const groups = new Map<string, string[]>();
  for (const { id, name } of entries) {
    const key = name.trim().normalize('NFKC').toLowerCase();
    const ids = groups.get(key) ?? [];
    ids.push(id);
    groups.set(key, ids);
  }
  const suffixes = new Map<string, string>();
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const unique = new Set(ids.map(id => id.slice(-6))).size === ids.length;
    for (const id of ids) suffixes.set(id, unique ? id.slice(-6) : id);
  }
  return new Map(entries.map(({ id, name }) => [id, suffixes.has(id) ? `${name} · ${suffixes.get(id)}` : name]));
}

/** A user-supplied name such as "constructor" must never resolve to an inherited property. */
export function grantTitle(titles: Readonly<Record<string, string>>, id: string): string {
  if (!Object.hasOwn(titles, id)) return id;
  const entries = Object.entries(titles).map(([id, name]) => ({ id, name }));
  return distinctTitles(entries).get(id) ?? id;
}

export const APP_ID_LIMIT = 80;
export const APP_RESOURCE_LIMIT = 200;
export const MAX_GRANTED_RESOURCES = 50;
export const APP_SOURCE_CHANGED = '所选应用的账号或授权已变化。请到插件市场为这个助手重新授权，或重新选择资料。';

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
