import type { Static, TSchema } from '@earendil-works/pi-ai';

/**
 * The contract every connector plugin implements (v2, see docs/design/2026-10-22-connector-contract-v2.md).
 * Plugins never see the user's token: they reach the service only through the client the framework hands them
 * (HTTP, IMAP or a local process), which adds the credential, keeps to the declared target and enforces limits.
 */

interface FormField {
  key: string;
  label: string;
  placeholder?: string;
  /** Closed set of non-secret choices. The catalog preselects the installed value when available. */
  options?: readonly { value: string; label: string; tokenUrl?: string }[];
  defaultValue?: string;
  /** At most one field is sensitive: the auth's tokenField. It goes to the credential file; the rest to the install. */
  sensitive: boolean;
  required: boolean;
}

/** How the framework attaches the token to each request. */
type TokenPlacement =
  | { kind: 'header'; name: string; prefix: string }
  | { kind: 'query'; name: string };

interface AuthBase {
  fields: readonly FormField[];
  /** Where the user gets the token, app or program. */
  tokenUrl: string;
  scopesHint: string;
}

/** A token the user pastes; the framework sends it as-is. */
interface TokenAuth extends AuthBase {
  kind: 'token';
  /** The form field that holds the token. */
  tokenField: string;
  placement: TokenPlacement;
}

interface ExchangedToken {
  token: string;
  expiresInSeconds: number;
}

/**
 * An app id and secret the framework trades for a short-lived token, cached in memory and exchanged again shortly
 * before it expires or once after a 401. The secret is saved like a token; the other fields are kept as settings.
 */
export interface AppCredentialsAuth extends AuthBase {
  kind: 'app_credentials';
  /** The form field that holds the app secret. */
  tokenField: string;
  /** How the exchanged token is attached. */
  placement: TokenPlacement;
  /**
   * The only plugin code that sees the secret: it must not log it or put it in an error. `http` carries no
   * credential. A refused id or secret throws ConnectorError('needs_reauth').
   */
  exchange(fields: Readonly<Record<string, string>>, http: ConnectorWriteHttp): Promise<ExchangedToken>;
}

/** No secret: the framework runs the plugin's program, which keeps its own login in a Dailybot-owned directory. */
interface LocalProcessAuth extends AuthBase {
  kind: 'local_process';
}

/**
 * What a Bot is granted. The tool argument that names it is RESOURCE_PARAMETERS[kind]. `account` is data that
 * belongs to the connected account as a whole (meetings, calendar, contacts), granted as one item such as `account:me`.
 */
export type ConnectorResourceKind = 'repository' | 'chat' | 'page' | 'mailbox' | 'account';

export const RESOURCE_PARAMETERS: Readonly<Record<ConnectorResourceKind, string>> = {
  repository: 'repo',
  chat: 'chat',
  page: 'page',
  mailbox: 'mailbox',
  account: 'account',
};

interface ManifestBase {
  id: string;
  name: string;
  description: string;
  /** Raised when what the plugin stores or needs changes; installs made under an older version must re-verify. */
  version: number;
  /** Resource ids of different kinds share one grant list, so a plugin with several kinds keeps their ids distinct. */
  resource: {
    kind: ConnectorResourceKind;
    label: string;
    /** What the picker asks for when checkResource takes typed input; defaults to a link or id. */
    pasteHint?: string;
    /** checkResource can authoritatively check one saved id with one request, independent of list access. */
    exactLookup?: boolean;
  };
}

/** An HTTPS service (GitHub, Gitee, Feishu, Notion). */
export interface ConnectorManifest extends ManifestBase {
  /** https only; every request path is resolved against it. */
  apiBase: string;
  /** Only these fixed bases can be selected by the 'domain' field. Earlier installs use apiBase. */
  domains?: readonly { value: string; name: string; apiBase: string }[];
  auth: TokenAuth | AppCredentialsAuth;
  /** Fixed headers the service requires on every request (e.g. Notion-Version); never auth, body type or host. */
  headers?: Readonly<Record<string, string>>;
  /** The only paths postJson may reach (a `*` stands for one path segment); the service's documented query endpoints. */
  queryPaths?: readonly string[];
  /**
   * Services such as Feishu answer most failures with HTTP 400 and a code in the body. Given a failed reply's status
   * and JSON body, returns its kind, or undefined to fall back to the status.
   */
  errorKind?: (status: number, body: unknown) => ConnectorErrorKind | undefined;
}

/** A mail server reached over IMAP with implicit TLS; host, port and user come from the install form. */
interface ImapConnectorManifest extends ManifestBase {
  /** tokenField holds the password; it is sent only by the framework's LOGIN. */
  auth: Omit<TokenAuth, 'placement'>;
  imap: { hostField: string; portField: string; userField: string };
}

/** A program on this computer, started without a shell and with its own state directory. */
interface ProcessConnectorManifest extends ManifestBase {
  auth: LocalProcessAuth;
  process: {
    /** An absolute path, or a name looked up on the host's PATH. */
    command: string;
    /** An optional form field where the user gives the program's absolute path instead. */
    commandField?: string;
    /** Environment variables set to the connector's state directory, e.g. DAYUAN_STATE_DIR. */
    stateEnv: readonly string[];
    /** The program's own QR login, which Settings can run as a cancellable session (see login.ts). */
    login?: {
      /** The login command as typed in a terminal, e.g. ['auth', 'init']; also shown as the terminal fallback. */
      args: readonly string[];
      /** What Settings adds: no prompts, no browser, and the QR written as a PNG to `qrFile` (an absolute path). */
      qrArgs(qrFile: string): readonly string[];
    };
  };
}

export interface ConnectorAccount {
  /** Stable provider/tenant/app/subject identity; never a display name. */
  principalKey?: string;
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

export interface ConnectorResourcePage {
  items: ConnectorResource[];
  hasMore: boolean;
  /** Some sources were unavailable. Never echo request parameters, paths or upstream error bodies. */
  warnings?: string[];
}

/** Maximum number of pages verified in one grant save. */
export const GRANT_CHECK_PAGES = 10;

/** Private to one sequential grant check. Never returned to the picker or persisted. */
export interface ConnectorGrantScan {
  cursor?: string;
  /** When checkResource itself searches this list, explain a miss without repeating those same reads for each id. */
  listOnlyReason?: string;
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

/**
 * A refusal Dailybot makes from its own state (the connection is being changed, disconnected or needs re-entry),
 * not the service's answer: trying the same call again gets the same refusal, so the loop guard counts it.
 */
export class ConnectorRefusal extends ConnectorError {}

export type QueryValue = string | number | boolean | undefined;

export interface ConnectorHttp {
  /** The bound service, so the plugin can select matching resource and receipt links. */
  readonly apiBase?: string;
  /** GET a path under the manifest's apiBase and return the parsed JSON body. */
  getJson(path: string, query?: Record<string, QueryValue>): Promise<unknown>;
  /** A query the service only offers as POST (e.g. a search); it changes nothing, so failures are never uncertain. */
  postJson(path: string, body: Record<string, unknown>): Promise<unknown>;
}

export interface ConnectorWriteHttp extends ConnectorHttp {
  /** Send once. Timeouts, dropped connections and 5xx throw ConnectorError('uncertain'): the write may have landed. */
  sendJson(
    method: 'POST' | 'PATCH',
    path: string,
    body: Record<string, unknown>,
    query?: Record<string, QueryValue>
  ): Promise<unknown>;
}

export type ImapPart = string | { literal: string };

/** An authenticated IMAP session for one call; the framework logs in first and logs out afterwards. */
export interface ConnectorImap {
  /**
   * Send one tagged command and return the raw bytes of its untagged responses. Strings must not contain CR or LF;
   * text from the model goes in a literal. NO and BAD throw ConnectorError('invalid').
   */
  command(parts: readonly ImapPart[]): Promise<Buffer>;
}

export interface ProcessOutput {
  /** null when the program was ended by a signal. */
  exitCode: number | null;
  stdout: string;
  /** Cut to the framework's limit; may hold the program's own messages, so do not pass it on unread. */
  stderr: string;
}

/** The plugin's program, run with an argument array (never a shell). */
export interface ConnectorProcessRuns {
  /** Run once and collect the output. A missing program, timeout or oversized output throws 'unavailable'. */
  run(args: readonly string[], options?: { stdin?: string }): Promise<ProcessOutput>;
  /** Start the program as a stdio MCP server, call one tool and stop it; returns the call's `result`. */
  callMcpTool(args: readonly string[], tool: string, input: Record<string, unknown>): Promise<unknown>;
}

/** What read tools, listResources and checkResource get. */
export interface ConnectorProcess extends ConnectorProcessRuns {
  /**
   * Read a text file the program wrote during the run that returned `from` (e.g. a long body it saved instead of
   * printing) and delete it. Only a regular file with one link, below the state directory's tmp (the program's
   * TMPDIR), modified since that run started and no larger than PROCESS_OUTPUT_FILE_BYTES, is read; anything else
   * throws a readable ConnectorError. `from` must be an output this client's own `run` returned. Pass only a path
   * the program printed, never one from the model. The text is cut to CONNECTOR_BODY_CHARACTERS.
   */
  readOutputFile(path: string, from: ProcessOutput): Promise<{ text: string; truncated: boolean }>;
}

/** Writes and their reconcile get the program but not readOutputFile. */
export interface ConnectorWriteProcess extends ConnectorProcessRuns {
  /** Run once for a write. Once started, a timeout, kill or oversized output throws 'uncertain'. */
  runOnce(args: readonly string[], options?: { stdin?: string }): Promise<ProcessOutput>;
  /**
   * One MCP tool call that writes. Once the call is sent, a JSON-RPC error, an `isError` result, a timeout or an
   * exit throws 'uncertain' (reconciled, never resent); before that, the program is just unavailable.
   */
  callMcpToolOnce(args: readonly string[], tool: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface ConnectorToolResult {
  items: unknown[];
  /** Links the reply can cite. */
  urls: string[];
  /** True when the list or a body was cut to the framework's limits. */
  truncated: boolean;
  /** Host-only. A notice in place of a body must not be counted as a successful read or detected from its text. */
  coverage?: { unavailable?: number; partial?: boolean; documentRevision?: number; documentMismatch?: boolean };
}

/**
 * What a tool call gets: its transport's client and the granted resource id. `repo` is the v1 name of the resource
 * id and is kept for every kind, because it is also the name saved in write cards and external actions.
 */
type ReadContext<C> = C & { repo: string };

export interface ConnectorReadTool<S extends TSchema = TSchema, C = { http: ConnectorHttp }> {
  name: string;
  label: string;
  description: string;
  effect: 'read';
  /** Which granted resource the call names; defaults to the manifest's kind. */
  resource?: ConnectorResourceKind;
  /** Must include the resource's string property, RESOURCE_PARAMETERS[kind] (`repo` for repositories). */
  parameters: S;
  execute(args: Static<S>, context: ReadContext<C>): Promise<ConnectorToolResult>;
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

export interface ConnectorWriteTool<
  S extends TSchema = TSchema,
  W = { http: ConnectorWriteHttp },
  C = { http: ConnectorHttp },
> {
  name: string;
  label: string;
  description: string;
  effect: 'external_send';
  /** Which granted resource the call names; defaults to the manifest's kind. */
  resource?: ConnectorResourceKind;
  /** Must include the resource's string property, RESOURCE_PARAMETERS[kind] (`repo` for repositories). */
  parameters: S;
  /**
   * The one string parameter the user may rewrite on the card before confirming (the message or body, which the
   * preview shows as `body`). Its schema's maxLength is the limit for the edit too. Omitted: the card is not editable.
   */
  editable?: string;
  /** What the confirmation card shows. Only the manifest's selected service name is passed, never settings. */
  preview(args: Static<S>, serviceName?: string): ConnectorWritePreview;
  /** Send once. `marker` must end up in the created body so reconcile can find it. */
  send(args: Static<S>, context: ReadContext<W> & { marker: string }): Promise<ConnectorReceipt>;
  /**
   * After an uncertain send, look for the marker among items created since `since` (ISO time the send was saved).
   * Return the receipt when found; 'absent' only when the listing provably covers everything created since `since`
   * (e.g. the oldest item returned is older, or the list ended); undefined when that cannot be shown.
   * A wrong 'absent' invites a duplicate send, so when in doubt return undefined.
   * `settings` are the connection's non-secret form fields (e.g. Feishu's app_id), so a read-back can tell the
   * connection's own items from others'; the framework always passes them (a direct call in a test may not).
   */
  reconcile(
    args: Static<S>,
    context: ReadContext<C> & { marker: string; since: string; settings?: Readonly<Record<string, string>> }
  ): Promise<ConnectorReceipt | 'absent' | undefined>;
}

interface PluginShape<M, C> {
  manifest: M;
  verify(client: C): Promise<ConnectorAccount>;
  listResources(client: C, page: number, scan?: ConnectorGrantScan): Promise<ConnectorResourcePage>;
  /**
   * Optional: turns a pasted link or id into a resource the connection can open right now, for resources the list
   * cannot show (a Feishu document shared to the app). It must prove access with a read, and returns undefined for
   * input that is not one of its resources or does not exist; a refusal with a readable reason may throw instead.
   * The returned id is what gets granted, so it follows the same `<kind>:<id>` rule as listed ids.
   */
  checkResource?(client: C, input: string): Promise<ConnectorResource | undefined>;
}

/** An HTTPS plugin, the v1 shape: no `transport` means HTTPS. */
export interface ConnectorPlugin extends PluginShape<ConnectorManifest, ConnectorHttp> {
  transport?: 'https';
  readTools: readonly ConnectorReadTool[];
  writeTools: readonly ConnectorWriteTool[];
}

/** Where a folder's new mail starts: UIDs below uidNext were already seen under this uidValidity. */
export interface MailCursor {
  uidValidity: number;
  uidNext: number;
}

export interface MailHeaders {
  uid: number;
  from: string;
  to: string;
  cc?: string;
  /** Delivered-To and X-Original-To, every occurrence: for matching only, never copied into a run. */
  deliveredTo?: string;
  subject: string;
  date: string;
}

export interface PolledMail extends MailHeaders {
  body: string;
  truncated: boolean;
}

export interface MailPollInput {
  mailbox: string;
  /** None on the first look: the folder's current end becomes the cursor and no old mail is read. */
  cursor?: MailCursor;
  matches: (mail: MailHeaders) => boolean;
  /** Bodies read for at most this many matching mails; the rest are counted. */
  maxMessages: number;
  /** Headers checked for at most this many new mails; the rest wait for the next poll. */
  scanLimit: number;
}

export interface MailPollResult {
  cursor: MailCursor;
  /** The folder's UIDVALIDITY changed: the cursor starts again and nothing older is replayed. */
  reset: boolean;
  /** Every new mail that matched, oldest first; `mails` has the bodies of the first few. */
  matchedUids: number[];
  mails: PolledMail[];
  /** New mails past scanLimit: not checked yet, left above the cursor for the next poll. */
  unscanned: number;
}

/** Read-only: sending mail is not part of the contract. */
export interface ImapConnectorPlugin extends PluginShape<ImapConnectorManifest, ConnectorImap> {
  transport: 'imap';
  readTools: readonly ConnectorReadTool<TSchema, { imap: ConnectorImap }>[];
  writeTools: readonly [];
  /** New mail for plan triggers (R2-19): EXAMINE and BODY.PEEK only, so nothing is marked read. */
  mail?: {
    poll(imap: ConnectorImap, input: MailPollInput): Promise<MailPollResult>;
    /** The folder's latest few mails' headers, newest first, for a trigger's dry run. */
    recent(imap: ConnectorImap, mailbox: string, count: number): Promise<MailHeaders[]>;
  };
}

export interface ProcessConnectorPlugin extends PluginShape<ProcessConnectorManifest, ConnectorProcess> {
  transport: 'process';
  readTools: readonly ConnectorReadTool<TSchema, { process: ConnectorProcess }>[];
  writeTools: readonly ConnectorWriteTool<TSchema, { process: ConnectorWriteProcess }, { process: ConnectorProcessRuns }>[];
}

/** Any plugin; the framework branches on `transport`. */
export type AnyConnectorPlugin = ConnectorPlugin | ImapConnectorPlugin | ProcessConnectorPlugin;

type ResourceNamer = { resource?: ConnectorResourceKind };

function toolKind(plugin: AnyConnectorPlugin, tool: ResourceNamer): ConnectorResourceKind {
  return tool.resource ?? plugin.manifest.resource.kind;
}

/** The argument a tool's call names its resource with. */
export function resourceParameter(plugin: AnyConnectorPlugin, tool: ResourceNamer): string {
  return RESOURCE_PARAMETERS[toolKind(plugin, tool)];
}

/** Every kind the plugin's manifest and tools name. */
export function resourceKinds(plugin: AnyConnectorPlugin): ConnectorResourceKind[] {
  const tools: readonly ResourceNamer[] = [...plugin.readTools, ...plugin.writeTools];
  return [...new Set([plugin.manifest.resource.kind, ...tools.map(tool => toolKind(plugin, tool))])];
}

/**
 * With more than one kind, resource ids are `<kind>:<id>` and a tool only accepts its own kind, so a granted chat
 * never authorises a page that happens to share its id. A single-kind plugin keeps plain ids (v1 repositories).
 */
export function resourceFits(plugin: AnyConnectorPlugin, tool: ResourceNamer, id: string): boolean {
  return resourceKinds(plugin).length === 1 || id.startsWith(`${toolKind(plugin, tool)}:`);
}

/** Whether some write tool may name this granted id; a connector that writes to chats may only read its pages. */
export function resourceWritable(plugin: AnyConnectorPlugin, id: string): boolean {
  const tools: readonly ResourceNamer[] = plugin.writeTools;
  return tools.some(tool => resourceFits(plugin, tool, id));
}

interface EditableField {
  name: string;
  minLength: number;
  maxLength: number;
}

/** What editableField reads from a write tool, whatever its transport. */
export type EditableTool = { name: string; editable?: string; parameters: TSchema };

/**
 * The parameter a write tool lets the user rewrite, with the limits read from its own schema so the card, the
 * confirm endpoint and the model's tool call share one constant. A declaration that names no bounded string is a
 * plugin bug and throws.
 */
export function editableField(tool: EditableTool): EditableField | undefined {
  if (!tool.editable) return undefined;
  const properties = asRecord(asRecord(tool.parameters).properties);
  const schema = asRecord(properties[tool.editable]);
  const maxLength = asNumber(schema.maxLength);
  if (schema.type !== 'string' || maxLength === undefined) {
    throw new Error(`连接器写入工具 ${tool.name} 的可编辑参数 ${tool.editable} 必须是有长度上限的文本`);
  }
  return { name: tool.editable, minLength: asNumber(schema.minLength) ?? 0, maxLength };
}

export { RESOURCE_INPUT_CHARACTERS } from '../../contracts/work-link.js';

/** Limits every tool result shares, so one call cannot flood the model context. */
export const CONNECTOR_LIST_LIMIT = 30;
export const CONNECTOR_COMMENT_LIMIT = 20;
export const CONNECTOR_BODY_CHARACTERS = 4000;

// Narrowing helpers: API bodies arrive as unknown and are checked field by field at this boundary.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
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

/** A Markdown body with its marker appended. */
export function withMarker(body: string, marker: string): string {
  return `${body}\n\n${markerComment(marker)}`;
}

/**
 * A reconcile's `since` is the host's clock, but services filter and stamp with their own; widening the window by
 * this margin keeps a host running ahead from filtering out its own write and calling it absent.
 */
export const CLOCK_SKEW_MS = 5 * 60_000;

/** The write landed but the answer is unreadable: only a read-back can tell what was created. */
export const NO_RECEIPT = '已发送，但没有收到可用的回执，需要核对';
