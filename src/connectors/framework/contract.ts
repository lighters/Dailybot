import type { Static, TSchema } from '@earendil-works/pi-ai';

/**
 * The contract every connector plugin implements. Plugins never see the user's token: they reach the service
 * only through the ConnectorHttp the framework hands them, which adds the credential and refuses other hosts.
 */

export interface FormField {
  key: string;
  label: string;
  placeholder?: string;
  sensitive: boolean;
  required: boolean;
}

/** How the framework attaches the token to each request. */
export type TokenPlacement =
  | { kind: 'header'; name: string; prefix: string }
  | { kind: 'query'; name: string };

export interface ConnectorManifest {
  id: string;
  name: string;
  description: string;
  /** Raised when what the plugin stores or needs changes; installs made under an older version must re-verify. */
  version: number;
  /** https only; every request path is resolved against it. */
  apiBase: string;
  auth: {
    kind: 'token';
    fields: readonly FormField[];
    /** The form field that holds the token. */
    tokenField: string;
    placement: TokenPlacement;
    tokenUrl: string;
    scopesHint: string;
  };
  resource: { kind: 'repository'; label: string };
}

export interface ConnectorAccount {
  login: string;
  name?: string;
  avatarUrl?: string;
}

export interface ConnectorResource {
  /** owner/name */
  id: string;
  name: string;
  private: boolean;
  url: string;
}

export type ConnectorErrorKind =
  | 'needs_reauth'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'invalid'
  | 'unavailable'
  | 'uncertain';

/** Thrown by the framework's HTTP layer and by plugins; the message is readable Chinese without tokens or URLs. */
export class ConnectorError extends Error {
  constructor(public kind: ConnectorErrorKind, message: string) {
    super(message);
  }
}

export type QueryValue = string | number | boolean | undefined;

export interface ConnectorHttp {
  /** GET a path under the manifest's apiBase and return the parsed JSON body. */
  getJson(path: string, query?: Record<string, QueryValue>): Promise<unknown>;
}

export interface ConnectorWriteHttp extends ConnectorHttp {
  /** Send once. Timeouts, dropped connections and 5xx throw ConnectorError('uncertain'): the write may have landed. */
  sendJson(method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>): Promise<unknown>;
}

export interface ConnectorToolResult {
  items: unknown[];
  /** Links the reply can cite. */
  urls: string[];
  /** True when the list or a body was cut to the framework's limits. */
  truncated: boolean;
}

export interface ConnectorReadTool<S extends TSchema = TSchema> {
  name: string;
  label: string;
  description: string;
  effect: 'read';
  /** Must include a `repo` string property (owner/name). */
  parameters: S;
  execute(args: Static<S>, context: { http: ConnectorHttp; repo: string }): Promise<ConnectorToolResult>;
}

export interface ConnectorReceipt {
  id: string;
  url: string;
}

export interface ConnectorWritePreview {
  target: string;
  title: string;
  body: string;
  /** Anything else the write sends (labels, assignees…), one short line each; the card shows every line. */
  details?: string[];
}

export interface ConnectorWriteTool<S extends TSchema = TSchema> {
  name: string;
  label: string;
  description: string;
  effect: 'external_send';
  /** Must include a `repo` string property (owner/name). */
  parameters: S;
  /** What the confirmation card shows. No network access. */
  preview(args: Static<S>): ConnectorWritePreview;
  /** Send once. `marker` must end up in the created body so reconcile can find it. */
  send(args: Static<S>, context: { http: ConnectorWriteHttp; repo: string; marker: string }): Promise<ConnectorReceipt>;
  /**
   * After an uncertain send, look for the marker among items created since `since` (ISO time the send was saved).
   * Return the receipt when found; 'absent' only when the listing provably covers everything created since `since`
   * (e.g. the oldest item returned is older, or the list ended); undefined when that cannot be shown.
   * A wrong 'absent' invites a duplicate send, so when in doubt return undefined.
   */
  reconcile(
    args: Static<S>,
    context: { http: ConnectorHttp; repo: string; marker: string; since: string }
  ): Promise<ConnectorReceipt | 'absent' | undefined>;
}

export interface ConnectorPlugin {
  manifest: ConnectorManifest;
  verify(http: ConnectorHttp): Promise<ConnectorAccount>;
  listResources(http: ConnectorHttp, page: number): Promise<{ items: ConnectorResource[]; hasMore: boolean }>;
  readTools: readonly ConnectorReadTool[];
  writeTools: readonly ConnectorWriteTool[];
}

/** Limits every tool result shares, so one call cannot flood the model context. */
export const CONNECTOR_LIST_LIMIT = 30;
export const CONNECTOR_COMMENT_LIMIT = 20;
export const CONNECTOR_BODY_CHARACTERS = 4000;

// Narrowing helpers: API bodies arrive as unknown and are checked field by field at this boundary.
export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Cut long text and say so; the second value tells the caller to set `truncated`. */
export function clip(text: string, limit = CONNECTOR_BODY_CHARACTERS): [string, boolean] {
  const characters = Array.from(text);
  return characters.length > limit ? [`${characters.slice(0, limit).join('')}…`, true] : [text, false];
}

/** The hidden marker a write appends to its body; reconcile searches for this exact text. */
export function markerComment(marker: string): string {
  return `<!-- ${marker} -->`;
}
