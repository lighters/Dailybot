import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { chmod, mkdir, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { Credential } from '@earendil-works/pi-ai';
import type { BotRoutine } from '../../bots/workspace.js';
import { routineAppSource } from '../../routines/app-source.js';
import { blockIssue } from '../../routines/issue-watch.js';
import {
  APP_RESOURCE_LIMIT, APP_SOURCE_CHANGED, type AppSource, type AppSourceReceipt, grantTitle, MAX_GRANTED_RESOURCES,
  sendOnly, wecomPageKind,
} from '../../contracts/app-source.js';
import { AppError, DISCONNECT_PENDING, WECOM_CLI_SETUP_REQUIRED, type ActionProposal } from '../../contracts/domain.js';
import type { FileCredentials } from '../../models/credentials.js';
import type { ProductStore } from '../../storage/product-store.js';
import {
  clip,
  ConnectorError,
  ConnectorRefusal,
  GRANT_CHECK_PAGES,
  RESOURCE_INPUT_CHARACTERS,
  resourceFits,
  resourceKinds,
  resourceWritable,
  type AppCredentialsAuth,
  type ConnectorAccount,
  type ConnectorErrorKind,
  type ConnectorGrantScan,
  type ConnectorHttp,
  type ConnectorImap,
  type ConnectorManifest,
  type AnyConnectorPlugin,
  type ConnectorPlugin,
  type ConnectorReceipt,
  type ConnectorResource,
  type ConnectorResourcePage,
  type ConnectorToolResult,
  type ConnectorWriteHttp,
  type ImapConnectorPlugin,
  type ProcessConnectorPlugin,
} from './contract.js';
import type { ExternalAction } from './actions.js';
import { resolveWecomCli, WecomCliUnavailable } from './cli-runtime.js';
import { installWecomCli, managedWecomCliPath, officialWecomCliRelease, type WecomCliRelease } from './wecom-install.js';
import { connectorFailure, createConnectorHttp, createRefreshingHttp, type ConnectorFetch } from './http.js';
import { connectTls, withImapSession, type SocketConnect } from './imap.js';
import { LOGIN_QR_FILE, LoginSession, type LoginView } from './login.js';
import { createConnectorProcess, PROCESS_TMP_DIR, type ProcessTarget } from './process.js';

export const CONNECTOR_CREDENTIALS_FILE = 'connector-credentials.json';
/** Under the data directory: one private directory per local-process connector, for its own login state. */
export const CONNECTOR_STATE_DIR = 'connector-state';
const CONNECTOR_INSTALL = 'connector-install';
const CONNECTOR_GRANT = 'connector-grant';
/** Per connector, the last connection revision; it outlives a disconnect so no older binding matches a later install. */
const CONNECTOR_REVISION = 'connector-revision';
/** One record per verified login directory and revision, so an uncertain write is checked with the login that sent it. */
const CONNECTOR_GENERATION = 'connector-generation';
/**
 * A connection change in progress, per connector. A change writes two places, the secret file and the store, and a
 * stop between them would leave a new secret under the old record (or a deleted secret under a live one); the change
 * is saved here first, so a restart can finish it or drop it (`recover`).
 */
const CONNECTOR_CHANGE = 'connector-change';
// The fields are optional on ConnectorInstall; every generation record carries both.
const generationKey = (id: string, generation?: string, revision?: number) => `${id}:${generation}:${revision}`;
export { MAX_GRANTED_RESOURCES };
/** A granted resource's title, kept for display only; longer names are cut. */
export const GRANT_TITLE_CHARACTERS = 100;
/** An exchanged app token is replaced this long before it expires, so no request goes out with a dying token. */
export const APP_TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
/** One connection form field; the install and login routes cap every field, the token included, at this. */
export const SETTING_CHARACTERS = 500;
const MAX_PORT = 65_535;
const HOST = /^[A-Za-z0-9.:-]+$/u;
const DEFAULT_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const NO_WRITE_TOOL = '这个连接器没有该写入操作';
const NO_MAIL_EVENTS = '这个连接器不能按新邮件触发计划';
const CONNECTION_CHANGING = '连接正在更新，请稍候再试';
const CONNECTION_CHANGED = '连接已变化，请重新发起操作';
const STALE_GRANT = '授权已在别处修改，请刷新后再改';

const sameSet = (a: readonly string[], b: readonly string[]) => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every(item => right.has(item));
};

export interface GrantedResources {
  resources: string[];
  /** Display only; an id without one (granted before titles were kept) is shown as itself. */
  titles: Record<string, string>;
  /** The granted ids some write tool may name; the pages say 可读写 for these and 可读取 for the rest. */
  writable: string[];
}

export interface ConnectorGrantView extends GrantedResources {
  connectorId: string;
  /** A permission row refers to the connection displayed when the overview was opened. */
  connectionRevision?: number;
  name: string;
  resourceLabel: string;
  status: 'connected' | 'needs_reauth';
}

export interface ConnectionBinding {
  principalKey: string;
  connectionRevision: number;
  credentialGeneration?: string;
}

interface ConnectorInstall {
  principalKey?: string;
  connectionRevision?: number;
  credentialGeneration?: string;
  connectorId: string;
  account: ConnectorAccount;
  status: 'connected' | 'needs_reauth';
  manifestVersion: number;
  /** v2, optional: the form's non-secret fields (app id, mail host, program path). v1 installs have none. */
  settings?: Record<string, string>;
  installedAt: string;
  updatedAt: string;
}

/** The saved secret, tagged with the connection revision it was written for; secrets saved before the tag have none. */
interface ConnectorSecret {
  type: 'api_key';
  key: string;
  revision: number;
}

interface PendingInstall {
  kind: 'install';
  install: ConnectorInstall;
  changedIdentity: boolean;
  replaces: boolean;
}

/** The revision being removed: a disconnect left by an older build must not remove a connection made after it. */
type PendingChange = PendingInstall | { kind: 'uninstall'; connectionRevision?: number };

function secretRevision(credential: Credential | undefined): number | undefined {
  if (credential?.type !== 'api_key' || !('revision' in credential)) return undefined;
  return typeof credential.revision === 'number' ? credential.revision : undefined;
}

interface ConnectorGrant {
  botId: string;
  connectorId: string;
  resources: string[];
  /**
   * Optional, added 2026-10-23: each id's title as the list or check showed it when granted. Display only: access is
   * decided by `resources` and the service's own answer, never by a title. Older records have none.
   */
  titles?: Record<string, string>;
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
  writable: boolean;
  /** Whether typed or pasted input can be checked and added (checkResource). */
  pastable: boolean;
  pasteHint?: string;
  install?: Pick<ConnectorInstall, 'account' | 'status' | 'installedAt'> & {
    /** Identifies the connection displayed when the picker opened, including a reconnect to the same account. */
    revision?: number;
    /** The user disconnected it and a start could not finish (DISCONNECT_PENDING); its use is refused meanwhile. */
    disconnectPending?: true;
  };
  /** A local program with a QR login Settings can run. */
  login?: {
    /** Only for requests from this computer: the program's real state directory and the terminal fallback. */
    stateDir?: string;
    terminal?: string;
  };
}

type LoginCommand = NonNullable<ProcessConnectorPlugin['manifest']['process']['login']>;

const IDLE_LOGIN: LoginView = { state: 'idle', qr: false, qrVersion: 0 };
const NO_LOGIN = '这个连接器不能在设置页扫码登录';
const LOGIN_RUNNING = '已经在等待扫码；请先取消这一次';
const HOST_CLOSING = 'Dailybot 正在退出，请重新打开后再扫码登录';
const WECOM_SETUP_UNAVAILABLE = '当前平台或所选程序路径不支持自动安装企业微信连接组件';
const WECOM_SETUP_FAILED = '企业微信连接组件安装失败，请重试';
const WECOM_INSTALLING: LoginView = { state: 'installing', qr: false, qrVersion: 0 };
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u;

/** A shell-quoted word for the terminal fallback the user copies; the session itself never uses a shell. */
function quoted(word: string): string {
  return /^[A-Za-z0-9_./:=-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

interface ConnectorServiceOptions {
  /** Parent of the local-process connectors' state directories; required only when such a plugin is used. */
  stateDir?: string;
  /** How IMAP connects; tests pass a plain socket to a fake server. */
  connectSocket?: SocketConnect;
  now?: () => number;
  /** Tests shorten the QR login's wait and polling. */
  loginTimeoutMs?: number;
  loginPollMs?: number;
  testWecomCliRelease?: WecomCliRelease;
}

interface Credentials {
  generation: number;
  /** The process login directory this connection uses; absent for the legacy shared state directory. */
  credentialGeneration?: string;
  secret: string | undefined;
  settings: Readonly<Record<string, string>>;
}

/** One transport's client, bound to a plugin; IMAP opens its session per call. */
export interface ConnectorConnection {
  verify(): Promise<ConnectorAccount>;
  listResources(page: number, scan?: ConnectorGrantScan): Promise<ConnectorResourcePage>;
  /** undefined when the plugin has no checkResource, or the input is not a resource it can open. */
  checkResource(input: string): Promise<ConnectorResource | undefined>;
  read(tool: string, args: unknown, repo: string): Promise<ConnectorToolResult>;
  send(tool: string, args: unknown, repo: string, marker: string): Promise<ConnectorReceipt>;
  reconcile(tool: string, args: unknown, repo: string, marker: string, since: string): Promise<ConnectorReceipt | 'absent' | undefined>;
}

const grantId = (botId: string, connectorId: string) => `${botId}:${connectorId}`;

/** An install saved before bindings existed is identified by its account login, at revision 0. */
function bindingOf(install: ConnectorInstall): ConnectionBinding {
  return {
    principalKey: install.principalKey ?? `${install.connectorId}:${install.account.login}`,
    connectionRevision: install.connectionRevision ?? 0,
    ...(install.credentialGeneration ? { credentialGeneration: install.credentialGeneration } : {}),
  };
}

/** Several kinds share one grant list, so each id must say which kind it is (see resourceFits). */
function qualified(plugin: AnyConnectorPlugin, id: string): boolean {
  const kinds = resourceKinds(plugin);
  return kinds.length === 1 || kinds.some(kind => id.startsWith(`${kind}:`));
}

function named<T extends { name: string }>(tools: readonly T[], name: string): T {
  const tool = tools.find(t => t.name === name);
  if (!tool) throw new AppError(NO_WRITE_TOOL, 409);
  return tool;
}

/** What a newly admitted task may use; frozen like capabilities so later edits do not widen a running task. */
export function frozenConnectorGrants(
  store: ProductStore, botId: string, source?: AppSource,
): { connectorId: string; resources: string[]; principalKey?: string; connectionRevision?: number }[] {
  if (source && sendOnly(source.connectorId, source.resource)) {
    throw new AppError('企业微信会话只用于确认后发送消息，不能读取历史消息。请选择文档、表格或会议。');
  }
  const pending = source && store.get<PendingChange>(CONNECTOR_CHANGE, source.connectorId);
  if (pending) throw new AppError(pending.kind === 'uninstall' ? DISCONNECT_PENDING : CONNECTION_CHANGING, 409);
  const records = source
    ? [store.get<ConnectorGrant>(CONNECTOR_GRANT, grantId(botId, source.connectorId))]
    : store.listWhere<ConnectorGrant>(CONNECTOR_GRANT, { botId });
  const grants = records.flatMap(grant => {
    if (!grant?.resources.length || grant.botId !== botId || (source && grant.connectorId !== source.connectorId)) return [];
    const install = store.get<ConnectorInstall>(CONNECTOR_INSTALL, grant.connectorId);
    if (install?.status !== 'connected') return [];
    if (source && ((install.connectionRevision ?? 0) !== source.revision || !grant.resources.includes(source.resource))) return [];
    return [{
      connectorId: grant.connectorId, resources: source ? [source.resource] : [...grant.resources],
      ...(install.principalKey ? { principalKey: install.principalKey, connectionRevision: install.connectionRevision } : {}),
    }];
  });
  if (source && !grants.length) throw new AppError(APP_SOURCE_CHANGED, 409);
  return grants;
}

/**
 * Only the token field goes to the credential file; any other field is saved in the install record as plain text.
 * A plugin that marks another field sensitive would have that secret stored in the clear, so it is not loaded.
 */
function assertOneSecret(plugin: AnyConnectorPlugin): void {
  const auth = plugin.manifest.auth;
  const secretField = auth.kind === 'local_process' ? undefined : auth.tokenField;
  const stray = auth.fields.find(field => field.sensitive && field.key !== secretField);
  if (stray) throw new Error(`连接器 ${plugin.manifest.id} 的敏感字段 ${stray.label} 不是它唯一的令牌字段`);
}

function toAppError(error: unknown): never {
  if (error instanceof ConnectorError) {
    throw new AppError(error.message, error.kind === 'needs_reauth' ? 401 : error.kind === 'unavailable' ? 502 : 400);
  }
  throw error;
}

// An exchange is never a write: whatever else went wrong, the service is simply not usable right now.
function exchangeFailure(error: unknown): ConnectorError {
  if (error instanceof ConnectorError && error.kind !== 'uncertain') return error;
  return connectorFailure('unavailable');
}

/** Bind the token exchange and every API call to the same declared endpoint, without changing the shared plugin. */
function httpTarget(manifest: ConnectorManifest, settings: Credentials['settings']): ConnectorManifest {
  if (!manifest.domains || settings.domain === undefined) return manifest;
  const target = manifest.domains.find(option => option.value === settings.domain);
  if (!target) throw new ConnectorError('invalid', '服务域无效，请在设置中重新选择');
  return { ...manifest, name: target.name, apiBase: target.apiBase };
}

// What a resource check can say about one resource; anything else is about the connection.
const REFUSALS: ReadonlySet<ConnectorErrorKind> = new Set(['forbidden', 'not_found', 'invalid']);

/** Installs, secrets and per-Bot grants for the built-in connector plugins. Secrets never leave this service. */
export class ConnectorService {
  private plugins: Map<string, AnyConnectorPlugin>;
  private appTokens = new Map<string, { token: string; expiresAt: number; apiBase: string }>();
  private appTokenGenerations = new Map<string, number>();
  private changing = new Map<string, { kind: 'install' | 'uninstall' }>();
  /** At most one QR login per connector, kept only in memory: a host restart ends it (the program dies with it). */
  private logins = new Map<string, LoginSession>();
  /** Per connector, the last login step (start, cancel, uninstall) in line; see serial(). */
  private loginQueue = new Map<string, Promise<void>>();
  private closed = false;
  private wecomInstallAbort?: AbortController;
  private wecomInstallResult?: LoginView;
  /** Connectors with a grant save still checking, so repeated saves cannot pile up requests to the service. */
  private checking = new Set<string>();
  private now: () => number;

  constructor(
    private store: ProductStore,
    private secrets: FileCredentials,
    plugins: readonly AnyConnectorPlugin[],
    private fetcher: ConnectorFetch,
    private options: ConnectorServiceOptions = {}
  ) {
    for (const plugin of plugins) assertOneSecret(plugin);
    this.plugins = new Map(plugins.map(plugin => [plugin.manifest.id, plugin]));
    this.now = options.now ?? Date.now;
    for (const plugin of plugins) {
      const install = this.installed(plugin.manifest.id);
      if (plugin.transport === 'process' && install && !install.principalKey) this.markNeedsReauth(plugin.manifest.id);
    }
    // A host that stopped abruptly left its last QR behind; it must not be served or scanned later. (Its detached
    // login program may still be waiting out its own 5 minutes; see the QR login acceptance record.)
    if (options.stateDir) {
      for (const plugin of plugins) {
        if (plugin.transport === 'process' && plugin.manifest.process.login) {
          const root = join(options.stateDir, plugin.manifest.id);
          rmSync(join(root, LOGIN_QR_FILE), { force: true });
          const generations = join(root, 'generations');
          if (existsSync(generations)) {
            // A login cut off by the stop never became the install or a saved login; nothing can use its directory.
            const referenced = this.referencedGenerations(plugin.manifest.id);
            for (const entry of readdirSync(generations, { withFileTypes: true })) {
              if (!entry.isDirectory()) continue;
              const target = referenced.has(entry.name) ? join(generations, entry.name, LOGIN_QR_FILE) : join(generations, entry.name);
              rmSync(target, { recursive: true, force: true });
            }
          }
        }
      }
    }
  }

  /** Finishes or drops a connection change that a stop cut between its two writes; run once before anything else. */
  async recover(): Promise<void> {
    for (const plugin of this.plugins.values()) {
      const id = plugin.manifest.id;
      const pending = this.store.get<PendingChange>(CONNECTOR_CHANGE, id);
      if (!pending) continue;
      if (pending.kind === 'uninstall') {
        // Like a replacement below, a file that cannot be removed now does not keep the host from starting. The user
        // asked for the disconnect, so it is kept for the next start (settings show it, `saved` refuses the connection)
        // rather than dropped: dropping it would leave the secret on disk with nothing left to remove it.
        if (this.installed(id)?.connectionRevision !== pending.connectionRevision) {
          this.store.remove(CONNECTOR_CHANGE, id);
        } else {
          await this.secrets.delete(id).then(() => this.finishUninstall(plugin)).catch(() => undefined);
        }
        continue;
      }
      // The secret names the revision it was saved for: this one means the switch only lacked its record; any other
      // means the old account's secret is still the one on disk and nothing has changed. A file that cannot be read
      // now is not a reason to keep the host from starting; the change waits for the next start.
      const saved = await this.secrets.read(id).then(secretRevision, () => undefined);
      if (saved === undefined) continue;
      if (saved === pending.install.connectionRevision) this.commitInstall(id, pending);
      else this.store.remove(CONNECTOR_CHANGE, id);
    }
  }

  private referencedGenerations(id: string): Set<string> {
    const saved = this.store.listByIdPrefix<ConnectorInstall>(CONNECTOR_GENERATION, `${id}:`);
    const current = this.installed(id)?.credentialGeneration;
    return new Set([...saved.map(record => record.credentialGeneration), current].filter(name => name !== undefined));
  }

  plugin(id: string): AnyConnectorPlugin {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new AppError('没有这个连接器', 404);
    return plugin;
  }

  installed(id: string): ConnectorInstall | undefined {
    return this.store.get<ConnectorInstall>(CONNECTOR_INSTALL, id);
  }

  /** Reads and confirmation cards name the actual service even when a single catalog entry covers several. */
  serviceName(id: string): string {
    const { manifest } = this.plugin(id);
    if (!('domains' in manifest) || !manifest.domains) return manifest.name;
    return httpTarget(manifest, this.installed(id)?.settings ?? {}).name;
  }

  /** `local` adds what only this computer's own Settings may see: local paths. */
  catalog(local = false): ConnectorCatalogEntry[] {
    return [...this.plugins.values()].map(plugin => {
      const { manifest, writeTools, checkResource } = plugin;
      const install = this.installed(manifest.id);
      const pasteHint = manifest.resource.pasteHint;
      const login = plugin.transport === 'process' && plugin.manifest.process.login
        ? { login: local && this.options.stateDir ? this.loginPaths(plugin) : {} }
        : {};
      let tokenUrl = manifest.auth.tokenUrl;
      const fields = manifest.auth.fields.map(field => {
        const selected = field.options?.find(option => option.value === install?.settings?.[field.key]);
        if (!selected) return field;
        tokenUrl = selected.tokenUrl ?? tokenUrl;
        return { ...field, defaultValue: selected.value };
      });
      return {
        ...login,
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        fields,
        tokenUrl,
        scopesHint: manifest.auth.scopesHint,
        resourceLabel: manifest.resource.label,
        writable: writeTools.length > 0,
        pastable: checkResource !== undefined,
        ...(pasteHint ? { pasteHint } : {}),
        ...(install ? { install: this.installView(manifest.id, install) } : {}),
      };
    });
  }

  private installView(id: string, install: ConnectorInstall): NonNullable<ConnectorCatalogEntry['install']> {
    const view = {
      account: install.account, status: install.status, installedAt: install.installedAt, revision: install.connectionRevision ?? 0,
    };
    return this.disconnectPending(id) ? { ...view, disconnectPending: true } : view;
  }

  private disconnectPending(id: string): boolean {
    return this.store.get<PendingChange>(CONNECTOR_CHANGE, id)?.kind === 'uninstall';
  }

  /** Splits the form into the one secret and plain settings, and checks what each transport needs. */
  private formValues(plugin: AnyConnectorPlugin, fields: Record<string, unknown>): Credentials {
    const auth = plugin.manifest.auth;
    const secretField = auth.kind === 'local_process' ? undefined : auth.tokenField;
    const raw = (key: string) => (typeof fields[key] === 'string' ? String(fields[key]).trim() : '');
    const secret = secretField ? raw(secretField) : undefined;
    if (secretField && !secret) throw new AppError('请填写令牌');
    const settings: Record<string, string> = {};
    for (const field of auth.fields) {
      if (field.key === secretField) continue;
      let value = raw(field.key);
      if (field.options) {
        // Old forms omit the deployment. They may use the original default, never silently switch back to it.
        if (!Object.hasOwn(fields, field.key)) {
          const previous = this.installed(plugin.manifest.id)?.settings?.[field.key];
          if (previous === undefined || previous === field.defaultValue) value = field.defaultValue ?? '';
        }
        if (!field.options.some(option => option.value === value)) throw new AppError(`请选择${field.label}`);
      }
      if (field.required && !value) throw new AppError(`请填写${field.label}`);
      if (value.length > SETTING_CHARACTERS) throw new AppError(`${field.label}超过 ${SETTING_CHARACTERS} 字`);
      if (value) settings[field.key] = value;
    }
    if (plugin.transport === 'imap') {
      const port = Number(settings[plugin.manifest.imap.portField]);
      if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) throw new AppError('端口应为 1–65535 的整数');
      if (!HOST.test(settings[plugin.manifest.imap.hostField] ?? '')) throw new AppError('邮箱服务器地址无效');
    }
    if (plugin.transport === 'process') {
      const field = plugin.manifest.process.commandField;
      const command = field ? settings[field] : undefined;
      if (command !== undefined && !isAbsolute(command)) throw new AppError('程序路径应为以 / 开头的完整路径');
      if (command !== undefined && CONTROL_CHARACTER.test(command)) throw new AppError('程序路径里不能有控制字符');
    }
    return { secret, settings, generation: this.generation(plugin.manifest.id) };
  }

  private invalidateAppToken(id: string): number {
    this.appTokens.delete(id);
    const generation = this.generation(id) + 1;
    this.appTokenGenerations.set(id, generation);
    return generation;
  }

  private generation(id: string): number {
    return this.appTokenGenerations.get(id) ?? 0;
  }

  /** Credentials read before a reconnect, disconnect or reauth mark belong to an older connection. */
  private stale(id: string, credentials: Credentials): boolean {
    return credentials.generation !== this.generation(id);
  }

  private assertCurrentCredentials(id: string, credentials: Credentials): void {
    if (this.stale(id, credentials)) {
      throw new ConnectorError('unavailable', CONNECTION_CHANGED);
    }
  }

  /** Checks the credentials with the service first; nothing is saved unless they are accepted. */
  async install(id: string, fields: Record<string, unknown>): Promise<ConnectorAccount> {
    const plugin = this.plugin(id);
    const values = this.formValues(plugin, fields);
    if (this.logins.get(id)?.active()) throw new AppError(LOGIN_RUNNING, 409);
    const active = this.installed(id)?.credentialGeneration;
    return this.installCredentials(plugin, { ...values, ...(active ? { credentialGeneration: active } : {}) });
  }

  private async installCredentials(
    plugin: AnyConnectorPlugin, values: Credentials, signal?: AbortSignal
  ): Promise<ConnectorAccount> {
    const id = plugin.manifest.id;
    if (this.changing.has(id)) throw new AppError(CONNECTION_CHANGING, 409);
    const credentials = { ...values, generation: this.invalidateAppToken(id) };
    const previous = this.installed(id);
    // The user may have logged the program in from a terminal before connecting; that directory is theirs to keep.
    const ownsStateDir = !previous && plugin.transport === 'process' && this.options.stateDir !== undefined
      && !existsSync(this.stateDirFor(id));
    const change = { kind: 'install' as const };
    this.changing.set(id, change);
    // Set once the new secret is on disk: from then on the pending change stays for `recover` even if this call fails,
    // since dropping it would leave the new secret under the old record for good.
    let secretWritten = false;
    let marked: number | undefined;
    // An unfinished disconnect this install replaces in the change record; it comes back if the secret is never written.
    let disconnect: PendingChange | undefined;
    try {
      const account = await this.bind(plugin, credentials, signal).then(connection => connection.verify());
      if (signal?.aborted) throw new AppError('连接已取消');
      this.assertCurrentCredentials(id, credentials);
      const now = new Date().toISOString();
      // Grants were checked against the old account's access; a different account starts with none.
      const principalKey = account.principalKey
        ?? (plugin.transport === 'process' ? `unverified:${randomUUID()}` : `${id}:${account.login}`);
      // Legacy HTTPS records have the default domain's derived identity, even if a different domain reuses the login.
      // A legacy local program's fixed login alone proves nothing unless the new login establishes a principal.
      const changedIdentity = previous !== undefined && (previous.principalKey === undefined && plugin.transport === 'process'
        ? account.principalKey === undefined || previous.account.login !== account.login
        : bindingOf(previous).principalKey !== principalKey);
      const connectionRevision = Math.max(
        previous?.connectionRevision ?? 0,
        this.store.get<{ revision: number }>(CONNECTOR_REVISION, id)?.revision ?? 0
      ) + 1;
      const install: ConnectorInstall = {
        connectorId: id,
        principalKey,
        connectionRevision,
        ...(credentials.credentialGeneration ? { credentialGeneration: credentials.credentialGeneration } : {}),
        account,
        status: 'connected',
        manifestVersion: plugin.manifest.version,
        ...(Object.keys(credentials.settings).length ? { settings: { ...credentials.settings } } : {}),
        installedAt: previous?.installedAt ?? now,
        updatedAt: now,
      };
      const pending: PendingInstall = { kind: 'install', install, changedIdentity, replaces: previous !== undefined };
      const secret = credentials.secret;
      if (secret !== undefined) {
        disconnect = this.store.get<PendingChange>(CONNECTOR_CHANGE, id);
        this.store.put(CONNECTOR_CHANGE, id, pending);
        marked = connectionRevision;
        await this.secrets.modify(id, async () => {
          this.assertCurrentCredentials(id, credentials);
          const saved: ConnectorSecret = { type: 'api_key', key: secret, revision: connectionRevision };
          return saved;
        });
        secretWritten = true;
      }
      this.assertCurrentCredentials(id, credentials);
      this.commitInstall(id, pending);
      return account;
    } catch (error) {
      if (marked !== undefined && !secretWritten) this.dropPendingInstall(id, marked, disconnect);
      if (!this.stale(id, credentials)) this.appTokens.delete(id);
      // A first install that failed must not leave behind a directory it created; a re-check keeps the working login.
      if (ownsStateDir && !this.stale(id, credentials)) {
        await rm(this.stateDirFor(id), { recursive: true, force: true });
      }
      return toAppError(error);
    } finally {
      if (this.changing.get(id) === change) this.changing.delete(id);
    }
  }

  /** Saves a verified install with everything that changes alongside it; the pending change, if any, is done. */
  private commitInstall(id: string, { install, changedIdentity, replaces }: PendingInstall): void {
    this.store.transaction(() => {
      if (changedIdentity) {
        this.pauseDependentRoutines(id);
        this.removeGrants(id);
      }
      if (replaces) {
        this.invalidatePendingWrites(id);
        this.invalidateDocuments(id);
      }
      this.store.put(CONNECTOR_INSTALL, id, install);
      this.store.put(CONNECTOR_REVISION, id, { revision: install.connectionRevision });
      if (install.credentialGeneration) {
        this.store.put(CONNECTOR_GENERATION, generationKey(id, install.credentialGeneration, install.connectionRevision), install);
      }
      this.store.remove(CONNECTOR_CHANGE, id);
    });
  }

  /**
   * A failed install takes back its own pending change only; a disconnect that overtook it has saved its own. An
   * unfinished disconnect it had replaced is put back, so the next start still removes the old secret.
   */
  private dropPendingInstall(id: string, revision: number, replaced: PendingChange | undefined): void {
    const pending = this.store.get<PendingChange>(CONNECTOR_CHANGE, id);
    if (pending?.kind !== 'install' || pending.install.connectionRevision !== revision) return;
    if (replaced?.kind === 'uninstall') this.store.put(CONNECTOR_CHANGE, id, replaced);
    else this.store.remove(CONNECTOR_CHANGE, id);
  }

  private loginPaths(plugin: ProcessConnectorPlugin): { stateDir: string; terminal?: string } {
    const id = plugin.manifest.id;
    const generation = this.installed(id)?.credentialGeneration;
    const stateDir = this.stateDirFor(id, generation);
    if (generation) return { stateDir: id === 'wecom' ? join(stateDir, 'auth') : stateDir };
    const { command, stateEnv, login } = plugin.manifest.process;
    const words = [...stateEnv.map(name => `${name}=${quoted(stateDir)}`), ...[command, ...(login?.args ?? [])].map(quoted)];
    return { stateDir, terminal: words.join(' ') };
  }

  private loginPlugin(id: string): { plugin: ProcessConnectorPlugin; login: LoginCommand } {
    const plugin = this.plugin(id);
    const login = plugin.transport === 'process' ? plugin.manifest.process.login : undefined;
    if (plugin.transport !== 'process' || !login) throw new AppError(NO_LOGIN, 409);
    return { plugin, login };
  }

  /**
   * Starts the program's QR login in the connector's state directory. When it exits 0 the login is checked and the
   * install saved exactly as `install` does; a failed or cancelled first login removes the directory it created.
   */
  async startLogin(id: string, fields: Record<string, unknown>, installOfficialCli = false): Promise<LoginView> {
    const { plugin, login } = this.loginPlugin(id);
    const credentials = this.formValues(plugin, fields);
    if (installOfficialCli && (id !== 'wecom' || credentials.settings.program || !this.wecomSetup())) {
      throw new AppError(WECOM_SETUP_UNAVAILABLE);
    }
    return this.serial(id, async () => {
      if (this.closed) throw new AppError(HOST_CLOSING, 503);
      if (installOfficialCli && this.changing.has(id)) throw new AppError(CONNECTION_CHANGING, 409);
      if (this.logins.get(id)?.active()) throw new AppError(LOGIN_RUNNING, 409);
      const installation = installOfficialCli ? new AbortController() : undefined;
      if (id === 'wecom') {
        this.wecomInstallResult = undefined;
        this.wecomInstallAbort = installation;
      }
      try {
        this.logins.set(id, await this.launchLogin(plugin, login, credentials, installation?.signal));
      } catch (error) {
        if (installation && !this.closed) {
          const message = error instanceof AppError ? error.message : WECOM_SETUP_FAILED;
          this.wecomInstallResult = { state: 'failed', message, qr: false, qrVersion: 0 };
        }
        throw error;
      } finally {
        if (installation) this.wecomInstallAbort = undefined;
      }
      return this.loginView(id);
    });
  }

  /**
   * Starting, cancelling a login and removing the connection run one at a time per connector, so a close or uninstall
   * that arrives while a login is still being prepared waits for it (and then ends it) instead of racing the state
   * directory or leaving a program running.
   */
  private serial<T>(id: string, task: () => Promise<T>): Promise<T> {
    // The queue only orders the steps; each caller still gets its own task's error.
    const next = (this.loginQueue.get(id) ?? Promise.resolve()).then(task, task);
    this.loginQueue.set(id, next.then(() => undefined, () => undefined));
    return next;
  }

  private wecomSetup(): { program: string; release: WecomCliRelease } | undefined {
    const { stateDir, testWecomCliRelease } = this.options;
    const release = testWecomCliRelease ?? officialWecomCliRelease();
    return stateDir && release ? { program: managedWecomCliPath(stateDir), release } : undefined;
  }

  private async prepareLoginTarget(
    plugin: ProcessConnectorPlugin,
    credentials: Credentials,
    installation?: AbortSignal,
  ): Promise<ProcessTarget> {
    try {
      return await this.processTarget(plugin, credentials, installation);
    } catch (error) {
      if (!(error instanceof WecomCliUnavailable) || plugin.manifest.id !== 'wecom' || credentials.settings.program) throw error;
      const setup = this.wecomSetup();
      if (!setup) throw error;
      if (!installation) throw new AppError(error.message, 502, WECOM_CLI_SETUP_REQUIRED);
      installation.throwIfAborted();
      await installWecomCli(setup.program, setup.release, this.fetcher, installation);
      return this.processTarget(plugin, credentials, installation);
    }
  }

  private async launchLogin(
    plugin: ProcessConnectorPlugin,
    login: LoginCommand,
    credentials: Credentials,
    installation?: AbortSignal,
  ): Promise<LoginSession> {
    const id = plugin.manifest.id;
    const root = this.stateDirFor(id);
    const createdRoot = !existsSync(root);
    const staged = { ...credentials, credentialGeneration: randomUUID() };
    const stateDir = this.stateDirFor(id, staged.credentialGeneration);
    const qrFile = join(stateDir, LOGIN_QR_FILE);
    let target: ProcessTarget;
    try {
      target = await this.prepareLoginTarget(plugin, staged, installation);
      await rm(qrFile, { force: true });
      if (this.closed) throw new AppError(HOST_CLOSING, 503);
      installation?.throwIfAborted();
    } catch (error) {
      await rm(stateDir, { recursive: true, force: true });
      if (this.closed) throw new AppError(HOST_CLOSING, 503);
      return toAppError(error);
    }
    return new LoginSession({
      target,
      args: [...login.args, ...login.qrArgs(qrFile)],
      qrFile,
      complete: async signal => {
        await this.installCredentials(plugin, staged, signal);
      },
      discard: async () => {
        await rm(stateDir, { recursive: true, force: true });
        if (createdRoot && !this.installed(id)) await rm(root, { recursive: true, force: true });
      },
      timeoutMs: this.options.loginTimeoutMs,
      pollMs: this.options.loginPollMs,
      now: this.now,
    });
  }

  async readLogin(id: string): Promise<LoginView> {
    if (id === 'wecom' && this.wecomInstallAbort) return this.loginView(id);
    // Reopening Settings during preparation must see the new session once the pending start finishes.
    await this.loginQueue.get(id);
    return this.loginView(id);
  }

  loginView(id: string): LoginView {
    this.loginPlugin(id);
    if (id === 'wecom') {
      if (this.wecomInstallAbort) return WECOM_INSTALLING;
      if (this.wecomInstallResult) return this.wecomInstallResult;
    }
    return this.logins.get(id)?.view() ?? IDLE_LOGIN;
  }

  /** The QR the running login wrote, only while it waits for the scan. */
  loginQr(id: string): Buffer | undefined {
    this.loginPlugin(id);
    return this.logins.get(id)?.image();
  }

  async cancelLogin(id: string): Promise<LoginView> {
    this.loginPlugin(id);
    return this.serial(id, async () => {
      const session = this.logins.get(id);
      if (!session) return IDLE_LOGIN;
      session.stop('cancel');
      await session.finished;
      return session.view();
    });
  }

  /** Ends every QR login with the host, so no login program outlives it; no new login starts afterwards. */
  async close(): Promise<void> {
    this.closed = true;
    this.wecomInstallAbort?.abort();
    await Promise.all([...this.loginQueue.values()]);
    const sessions = [...this.logins.values()];
    for (const session of sessions) session.stop('cancel');
    await Promise.all(sessions.map(session => session.finished));
  }

  async uninstall(id: string): Promise<void> {
    const plugin = this.plugin(id);
    if (this.changing.get(id)?.kind === 'uninstall') throw new AppError(CONNECTION_CHANGING, 409);
    const change = { kind: 'uninstall' as const };
    this.changing.set(id, change);
    this.invalidateAppToken(id);
    try {
      // Starting a disconnect cancels any in-flight install, but its completion cannot release this exclusion.
      if (id === 'wecom') this.wecomInstallAbort?.abort();
      await this.serial(id, async () => {
        if (id === 'wecom') this.wecomInstallResult = undefined;
        const session = this.logins.get(id);
        if (!session) return;
        session.stop('cancel');
        await session.finished;
        this.logins.delete(id);
      });
      const previous = this.store.get<PendingChange>(CONNECTOR_CHANGE, id);
      const pending: PendingChange = { kind: 'uninstall', connectionRevision: this.installed(id)?.connectionRevision };
      this.store.put(CONNECTOR_CHANGE, id, pending);
      try {
        await this.secrets.delete(id);
      } catch (error) {
        // A fresh failure leaves the old connection whole; a previously saved disconnect must stay blocked.
        if (previous?.kind === 'uninstall') this.store.put(CONNECTOR_CHANGE, id, previous);
        else this.store.remove(CONNECTOR_CHANGE, id);
        throw error;
      }
      await this.finishUninstall(plugin);
      this.invalidateAppToken(id);
    } finally {
      if (this.changing.get(id) === change) this.changing.delete(id);
    }
  }

  /**
   * What a disconnect does once its secret is deleted; shared by a disconnect and its completion at startup, and every
   * step repeats safely after a stop.
   */
  private async finishUninstall(plugin: AnyConnectorPlugin): Promise<void> {
    const id = plugin.manifest.id;
    // The program's own login lives here; removing the connection removes it too.
    if (plugin.transport === 'process' && this.options.stateDir) {
      await rm(this.stateDirFor(id), { recursive: true, force: true });
    }
    this.store.transaction(() => {
      if (this.installed(id)) this.invalidateDocuments(id);
      this.store.remove(CONNECTOR_INSTALL, id);
      // Their login directories were just deleted; the account names they recorded go with them.
      for (const { connectionRevision, credentialGeneration } of this.store.listByIdPrefix<ConnectorInstall>(
        CONNECTOR_GENERATION, `${id}:`
      )) {
        this.store.remove(CONNECTOR_GENERATION, generationKey(id, credentialGeneration, connectionRevision));
      }
      this.removeGrants(id);
      this.invalidatePendingWrites(id);
      const unresolved = this.store.listWhere<ExternalAction>('external-action', { status: ['sending', 'outcome_unknown'] });
      for (const action of unresolved) {
        if (action.connectorId === id) {
          this.store.put('external-action', action.actionId, { ...action, reconciliationRevoked: true });
        }
      }
      this.store.remove(CONNECTOR_CHANGE, id);
    });
  }

  private removeGrants(id: string): void {
    for (const grant of this.store.listWhere<ConnectorGrant>(CONNECTOR_GRANT)) {
      if (grant.connectorId === id) this.store.remove(CONNECTOR_GRANT, grantId(grant.botId, id));
    }
  }

  private pauseDependentRoutines(id: string): void {
    const grants = this.store.listWhere<ConnectorGrant>(CONNECTOR_GRANT);
    for (const grant of grants) {
      if (grant.connectorId !== id || !grant.resources.length) continue;
      for (const routine of this.store.listWhere<BotRoutine>('bot-routine', { botId: grant.botId })) {
        if (routine.paused || routine.deleted) continue;
        const source = routineAppSource(this.store, routine);
        if (source && source.connectorId !== id) continue;
        if (routine.issueWatch && source?.connectorId === 'gitee') blockIssue(this.store, routine.id);
        this.store.put('bot-routine', routine.id, {
          ...routine, paused: true, revision: (routine.revision ?? 1) + 1,
          lastError: source ? APP_SOURCE_CHANGED : '连接账号已更换，请重新授权并确认计划', updatedAt: new Date().toISOString(),
        });
      }
    }
  }

  /** Only an invalidation signal. A client with an open quotation must discard it without fetching again. */
  private invalidateDocuments(id: string, botId?: string): void {
    if (id === 'wecom' || id === 'feishu') this.store.appendEvent({ type: 'document-access.revoked', botId, data: {} });
  }

  private invalidatePendingWrites(id: string): void {
    for (const proposal of this.store.listWhere<ActionProposal>('action-proposal', { status: ['pending'] })) {
      if (proposal.tool !== 'connector_write' || proposal.args.connectorId !== id) continue;
      this.store.put('action-proposal', proposal.proposalId, {
        ...proposal, status: 'failed', error: '连接账号已更新，请重新发起操作', updatedAt: new Date().toISOString(),
      });
    }
  }

  binding(id: string): ConnectionBinding {
    const install = this.installed(id);
    if (!install || install.status !== 'connected') throw new ConnectorRefusal('needs_reauth', '请重新连接账号');
    return bindingOf(install);
  }

  matchesBinding(id: string, frozen: { principalKey?: string; connectionRevision?: number }): boolean {
    const install = this.installed(id);
    if (!install || install.status !== 'connected') return false;
    if (!frozen.principalKey) return install.principalKey === undefined;
    // An install saved before bindings existed is compared by the same derived binding its cards were given.
    const current = bindingOf(install);
    return current.principalKey === frozen.principalKey && current.connectionRevision === frozen.connectionRevision;
  }

  /** Still granted right now: a running task may use less than it was admitted with, never more. */
  grantedNow(botId: string, id: string, repo: string): boolean {
    const grant = this.store.get<ConnectorGrant>(CONNECTOR_GRANT, grantId(botId, id));
    return grant?.botId === botId && grant.connectorId === id && grant.resources.includes(repo)
      && this.installed(id)?.status === 'connected';
  }

  markNeedsReauth(id: string, expected?: ConnectionBinding): void {
    if (expected && !this.matchesBinding(id, expected)) return;
    this.invalidateAppToken(id);
    const install = this.installed(id);
    if (!install || install.status === 'needs_reauth') return;
    const next: ConnectorInstall = { ...install, status: 'needs_reauth', updatedAt: new Date().toISOString() };
    this.store.put(CONNECTOR_INSTALL, id, next);
    this.invalidateDocuments(id);
  }

  private checkConnectionChange(id: string) {
    if (this.changing.has(id)) throw new ConnectorRefusal('unavailable', CONNECTION_CHANGING);
    // A disconnect the last start could not finish: the user asked for it, so the connection is not used meanwhile.
    const pending = this.store.get<PendingChange>(CONNECTOR_CHANGE, id);
    if (pending?.kind === 'uninstall') throw new ConnectorRefusal('unavailable', DISCONNECT_PENDING);
    return pending;
  }

  private async saved(plugin: AnyConnectorPlugin): Promise<Credentials> {
    const id = plugin.manifest.id;
    const pending = this.checkConnectionChange(id);
    const generation = this.generation(id);
    const install = this.installed(id);
    const credential = await this.secrets.read(id);
    const secret = credential?.type === 'api_key' ? credential.key : undefined;
    const credentials = { secret, settings: install?.settings ?? {}, generation };
    if (this.changing.has(id)) throw new ConnectorRefusal('unavailable', CONNECTION_CHANGING);
    this.assertCurrentCredentials(id, credentials);
    const needsSecret = plugin.manifest.auth.kind !== 'local_process';
    if (!install || install.status !== 'connected' || (needsSecret && !secret)) {
      throw new ConnectorError('needs_reauth', `${plugin.manifest.name} 未连接或令牌已失效，请在设置 → 连接里重新填写`);
    }
    // A change interrupted after the secret write must not exchange that secret at the previous installation's origin.
    if (pending?.kind === 'install' && secretRevision(credential) === pending.install.connectionRevision) {
      throw new ConnectorRefusal('unavailable', CONNECTION_CHANGED);
    }
    return { ...credentials, credentialGeneration: install.credentialGeneration };
  }

  /** The saved connection bound to its transport; plugin code receives the client but never the secret. */
  async connection(id: string, signal?: AbortSignal, beforeRead?: () => void): Promise<ConnectorConnection> {
    const plugin = this.plugin(id);
    return this.bind(plugin, await this.saved(plugin), signal, beforeRead);
  }

  /** Reconciliation may use a retained process generation, but never a replacement account's credentials. */
  async boundConnection(id: string, binding: ConnectionBinding, reconcile = false): Promise<ConnectorConnection> {
    const plugin = this.plugin(id);
    const install = this.installed(id);
    const current = install && bindingOf(install);
    const same = current?.principalKey === binding.principalKey
      && current.connectionRevision === binding.connectionRevision
      && current.credentialGeneration === binding.credentialGeneration;
    // connection() refuses an original install that itself lapsed; a replacement's state is not the original's.
    if (same) return this.connection(id);
    // A disconnect (no install, or one in progress) ends checks with every generation, retained or not.
    if (!install || this.changing.get(id)?.kind === 'uninstall') {
      throw new ConnectorError('needs_reauth', '原连接已断开，结果需要人工核对');
    }
    if (!reconcile || plugin.transport !== 'process' || !binding.credentialGeneration) {
      throw new ConnectorError('needs_reauth', '原连接已变更，结果需要人工核对');
    }
    const key = generationKey(id, binding.credentialGeneration, binding.connectionRevision);
    const generation = this.store.get<ConnectorInstall>(CONNECTOR_GENERATION, key);
    if (!generation || generation.principalKey !== binding.principalKey
      || generation.connectionRevision !== binding.connectionRevision) {
      throw new ConnectorError('needs_reauth', '原连接凭据不可用，结果需要人工核对');
    }
    if (!existsSync(this.stateDirFor(id, binding.credentialGeneration))) {
      throw new ConnectorError('needs_reauth', '原连接凭据已删除，结果需要人工核对');
    }
    return this.bind(plugin, {
      secret: undefined, settings: generation.settings ?? {}, credentialGeneration: binding.credentialGeneration,
      generation: this.generation(id),
    });
  }

  private async bind(
    plugin: AnyConnectorPlugin, credentials: Credentials, signal?: AbortSignal, beforeRead?: () => void
  ): Promise<ConnectorConnection> {
    if (plugin.transport === 'imap') return this.bindImap(plugin, credentials, signal);
    if (plugin.transport === 'process') return this.bindProcess(plugin, credentials, signal);
    return this.bindHttp(plugin, credentials, beforeRead);
  }

  private bindHttp(plugin: ConnectorPlugin, credentials: Credentials, beforeRead?: () => void): ConnectorConnection {
    const { settings } = credentials;
    const manifest = httpTarget(plugin.manifest, settings);
    const auth = manifest.auth;
    const beforeRequest = (write: boolean) => {
      // A document or Issue can need several requests, including retries after a token refresh.
      if (!write) beforeRead?.();
      if (this.stale(plugin.manifest.id, credentials)) {
        throw new ConnectorError(write ? 'forbidden' : 'unavailable', CONNECTION_CHANGED);
      }
    };
    const http: ConnectorWriteHttp = auth.kind === 'app_credentials'
      ? createRefreshingHttp(
        manifest,
        fresh => this.appToken(manifest, auth, credentials, fresh),
        this.fetcher,
        beforeRequest
      )
      : createConnectorHttp(manifest, credentials.secret, this.fetcher, beforeRequest);
    const checkedRead = <T>(result: Promise<T>): Promise<T> => result.catch((error: unknown) => {
      if (error instanceof ConnectorError && error.kind === 'needs_reauth') {
        this.assertCurrentCredentials(plugin.manifest.id, credentials);
      }
      throw error;
    });
    // Read tools get a client that cannot send.
    const read: ConnectorHttp = {
      apiBase: http.apiBase,
      getJson: (path, query) => checkedRead(http.getJson(path, query)),
      postJson: (path, body) => checkedRead(http.postJson(path, body)),
    };
    return {
      verify: () => plugin.verify(read),
      listResources: (page, scan) => plugin.listResources(read, page, scan),
      checkResource: async input => plugin.checkResource?.(read, input),
      read: (tool, args, repo) => named(plugin.readTools, tool).execute(args, { http: read, repo }),
      send: async (tool, args, repo, marker) => {
        try {
          return await named(plugin.writeTools, tool).send(args, { http, repo, marker });
        } catch (error) {
          if (error instanceof ConnectorError && error.kind === 'needs_reauth'
            && this.stale(plugin.manifest.id, credentials)) {
            // This is a definite refusal of older credentials, not an expired replacement account or an unknown write.
            throw new ConnectorError('forbidden', CONNECTION_CHANGED);
          }
          throw error;
        }
      },
      reconcile: (tool, args, repo, marker, since) =>
        named(plugin.writeTools, tool).reconcile(args, { http: read, repo, marker, since, settings }),
    };
  }

  private imapTarget(plugin: ImapConnectorPlugin, credentials: Credentials, signal?: AbortSignal) {
    const { hostField, portField, userField } = plugin.manifest.imap;
    return {
      host: credentials.settings[hostField] ?? '',
      port: Number(credentials.settings[portField]),
      user: credentials.settings[userField] ?? '',
      password: credentials.secret ?? '',
      connect: this.options.connectSocket ?? connectTls,
      signal,
    };
  }

  private bindImap(plugin: ImapConnectorPlugin, credentials: Credentials, signal?: AbortSignal): ConnectorConnection {
    const target = this.imapTarget(plugin, credentials, signal);
    const noWrite = () => Promise.reject(new AppError(NO_WRITE_TOOL, 409));
    return {
      // The plugin cannot see the form; the account is the mailbox typed there, so a different one drops old grants.
      verify: async () => ({
        ...(await withImapSession(target, imap => plugin.verify(imap))),
        login: `${target.user} · ${target.host}`,
      }),
      listResources: (page, scan) => withImapSession(target, imap => plugin.listResources(imap, page, scan)),
      checkResource: input => withImapSession(target, async imap => plugin.checkResource?.(imap, input)),
      read: (tool, args, repo) => withImapSession(target, imap => named(plugin.readTools, tool).execute(args, { imap, repo })),
      send: noWrite,
      reconcile: noWrite,
    };
  }

  private stateDirFor(id: string, generation?: string): string {
    if (!this.options.stateDir) throw new AppError('本机程序连接器没有可用的状态目录', 500);
    return generation ? join(this.options.stateDir, id, 'generations', generation) : join(this.options.stateDir, id);
  }

  /**
   * The program runs in a private directory under Dailybot's data, which is also its HOME, so it keeps its own
   * login there and does not pick up another app's. Only PATH and LANG come from the host's environment.
   */
  private async processTarget(plugin: ProcessConnectorPlugin, credentials: Credentials, signal?: AbortSignal): Promise<ProcessTarget> {
    const stateDir = this.stateDirFor(plugin.manifest.id, credentials.credentialGeneration);
    const tmp = join(stateDir, PROCESS_TMP_DIR);
    await mkdir(tmp, { recursive: true, mode: 0o700 });
    await chmod(stateDir, 0o700);
    const { command, commandField, stateEnv } = plugin.manifest.process;
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? DEFAULT_PATH,
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      HOME: stateDir,
      TMPDIR: tmp,
    };
    const configDir = plugin.manifest.id === 'wecom' && credentials.credentialGeneration ? join(stateDir, 'auth') : stateDir;
    if (configDir !== stateDir) await mkdir(configDir, { recursive: true, mode: 0o700 });
    for (const name of stateEnv) env[name] = configDir;
    const target = { command: (commandField && credentials.settings[commandField]) || command, cwd: stateDir, env, signal };
    if (plugin.manifest.id !== 'wecom') return target;
    const setup = this.wecomSetup();
    return (await resolveWecomCli(target, setup?.program, this.options.testWecomCliRelease !== undefined)).target;
  }

  private async bindProcess(plugin: ProcessConnectorPlugin, credentials: Credentials, signal?: AbortSignal): Promise<ConnectorConnection> {
    const client = createConnectorProcess(await this.processTarget(plugin, credentials, signal));
    const { settings } = credentials;
    const runs = { run: client.run, callMcpTool: client.callMcpTool };
    const read = { ...runs, readOutputFile: client.readOutputFile };
    const write = { ...runs, runOnce: client.runOnce, callMcpToolOnce: client.callMcpToolOnce };
    return {
      verify: () => plugin.verify(read),
      listResources: (page, scan) => plugin.listResources(read, page, scan),
      checkResource: async input => plugin.checkResource?.(read, input),
      read: (tool, args, repo) => named(plugin.readTools, tool).execute(args, { process: read, repo }),
      send: (tool, args, repo, marker) => named(plugin.writeTools, tool).send(args, { process: write, repo, marker }),
      reconcile: (tool, args, repo, marker, since) =>
        named(plugin.writeTools, tool).reconcile(args, { process: runs, repo, marker, since, settings }),
    };
  }

  /** The cached exchanged token, or a new one when it is close to expiry or the service just refused it. */
  private async appToken(
    manifest: ConnectorManifest,
    auth: AppCredentialsAuth,
    credentials: Credentials,
    fresh: boolean
  ): Promise<string> {
    const { id, apiBase } = manifest;
    this.assertCurrentCredentials(id, credentials);
    const cached = this.appTokens.get(id);
    if (!fresh && cached?.apiBase === apiBase && cached.expiresAt - this.now() > APP_TOKEN_REFRESH_MARGIN_MS) return cached.token;
    this.appTokens.delete(id);
    const fields = { ...credentials.settings, [auth.tokenField]: credentials.secret ?? '' };
    const exchanged = await auth.exchange(fields, createConnectorHttp(manifest, undefined, this.fetcher))
      .catch(error => {
        this.assertCurrentCredentials(id, credentials);
        throw exchangeFailure(error);
      });
    // A reconnect or disconnect may finish while this exchange is waiting; its token belongs only to that generation.
    this.assertCurrentCredentials(id, credentials);
    const lifetime = exchanged.expiresInSeconds;
    if (!exchanged.token || !Number.isFinite(lifetime) || lifetime <= 0) throw connectorFailure('unavailable');
    this.appTokens.set(id, { apiBase, token: exchanged.token, expiresAt: this.now() + lifetime * 1000 });
    return exchanged.token;
  }

  /**
   * One read-only mail session for a plan trigger; `account` is the mailbox typed in the form, so an event id names
   * which mailbox it came from. A refused login marks the connection for re-entry, like a tool call.
   */
  async mailSession<T>(
    id: string,
    use: (mail: NonNullable<ImapConnectorPlugin['mail']>, imap: ConnectorImap, account: string) => Promise<T>,
    signal?: AbortSignal
  ): Promise<{ account: string; result: T }> {
    const plugin = this.plugin(id);
    const mail = plugin.transport === 'imap' ? plugin.mail : undefined;
    if (plugin.transport !== 'imap' || !mail) throw new AppError(NO_MAIL_EVENTS, 409);
    const target = this.imapTarget(plugin, await this.saved(plugin), signal);
    try {
      return { account: target.user, result: await withImapSession(target, imap => use(mail, imap, target.user)) };
    } catch (error) {
      if (error instanceof ConnectorError && error.kind === 'needs_reauth') this.markNeedsReauth(id);
      throw error;
    }
  }

  /** Run one read tool against a granted resource; `signal` cancels a process or IMAP call. */
  async read(
    id: string, tool: string, args: unknown, repo: string, signal?: AbortSignal,
    authorization?: { botId: string; principalKey?: string; connectionRevision?: number }
  ): Promise<ConnectorToolResult> {
    const assertAllowed = () => {
      if (!authorization) return;
      this.checkConnectionChange(id);
      if (!this.matchesBinding(id, authorization) || !this.grantedNow(authorization.botId, id, repo)) {
        throw new ConnectorError('forbidden', '连接或资源授权已变更，请重新发起读取');
      }
    };
    assertAllowed();
    const connection = await this.connection(id, signal, assertAllowed);
    // Credential loading and program/version preparation await; revoke or switch can happen during either.
    assertAllowed();
    const result = await connection.read(tool, args, repo);
    if (result.coverage?.documentMismatch) throw new ConnectorError('not_found', '返回的原件与所选文档不符，请重新核对。');
    // Do not hand a late result to the model or count it as a successful read after a revocation.
    assertAllowed();
    return result;
  }

  private checkRevision(id: string, expected?: number, message = '连接已更换，请重新打开选择器'): void {
    if (expected === undefined) return;
    const install = this.installed(id);
    if (!install || (install.connectionRevision ?? 0) !== expected) throw new AppError(message, 409, 'connector_revision_changed');
  }

  /** A late result, including a provider error carried by HTTP 200, belongs only to the connection that read it. */
  private async resourceLookup<T>(
    id: string, revision: number | undefined, read: (connection: ConnectorConnection) => Promise<T>, stale = CONNECTION_CHANGED
  ): Promise<T> {
    this.checkRevision(id, revision);
    const version = revision ?? this.installed(id)?.connectionRevision ?? 0;
    const connection = await this.connection(id).catch(toAppError);
    this.checkRevision(id, version, stale);
    const result = await read(connection).catch(error => {
      if (error instanceof ConnectorError && error.kind === 'needs_reauth') {
        this.checkRevision(id, version, stale);
        this.markNeedsReauth(id);
      }
      return toAppError(error);
    });
    this.checkRevision(id, version, stale);
    return result;
  }

  async resources(id: string, page: number, revision?: number): Promise<ConnectorResourcePage> {
    return this.resourceLookup(id, revision, connection => connection.listResources(page));
  }

  grant(botId: string, id: string): string[] {
    return this.grantView(botId, id).resources;
  }

  /** The grant with the titles saved alongside it, for 助手详情 → 连接. */
  grantView(botId: string, id: string): GrantedResources {
    const plugin = this.plugin(id);
    const grant = this.store.get<ConnectorGrant>(CONNECTOR_GRANT, grantId(botId, id));
    const resources = grant?.resources ?? [];
    const writable = resources.filter(resource => resourceWritable(plugin, resource));
    const titles = { ...grant?.titles };
    // For repositories the complete owner/repo is both the name and the stable identity.
    if (id === 'gitee' || id === 'github') {
      for (const resource of resources) {
        if (resource.length > GRANT_TITLE_CHARACTERS) titles[resource] = resource;
      }
    }
    return { resources, titles, writable };
  }

  /** Freeze the name shown at send time so a later rename or reconnect cannot relabel old chat messages. */
  sourceReceipt(botId: string, source: AppSource): AppSourceReceipt {
    const { connectorId, resource } = source;
    if (this.changing.has(connectorId)) throw new AppError(CONNECTION_CHANGING, 409);
    const plugin = this.plugins.get(connectorId);
    if (!plugin || !plugin.readTools.some(tool => resourceFits(plugin, tool, resource))) throw new AppError(APP_SOURCE_CHANGED, 409);
    const { titles } = this.grantView(botId, connectorId);
    const title = grantTitle(titles, resource);
    return { service: this.serviceName(connectorId), title, wecomPage: wecomPageKind(connectorId, resource, title) };
  }

  /** Settings → 权限: what this Bot is granted right now, with names to show; empty and uninstalled grants are left out. */
  grantsFor(botId: string): ConnectorGrantView[] {
    return this.store.listWhere<ConnectorGrant>(CONNECTOR_GRANT, { botId }).flatMap(grant => {
      const plugin = this.plugins.get(grant.connectorId);
      const install = this.installed(grant.connectorId);
      if (!plugin || !install || !grant.resources.length) return [];
      const { resource } = plugin.manifest;
      return [{
        ...this.grantView(botId, grant.connectorId),
        connectorId: grant.connectorId,
        connectionRevision: install.connectionRevision ?? 0,
        name: this.serviceName(grant.connectorId),
        resourceLabel: resource.label,
        status: install.status,
      }];
    });
  }

  /** A pasted link or id, resolved to a resource the connection can open now; the picker then grants its id. */
  async checkResource(id: string, input: string, revision?: number): Promise<ConnectorResource> {
    const plugin = this.plugin(id);
    const text = input.trim();
    if (!text) throw new AppError('请粘贴链接或 ID');
    if (text.length > RESOURCE_INPUT_CHARACTERS) throw new AppError(`链接或 ID 超过 ${RESOURCE_INPUT_CHARACTERS} 字`);
    const { name, resource: kind } = plugin.manifest;
    if (!plugin.checkResource) throw new AppError(`${name}的${kind.label}只能从列表里选择`, 409);
    const resource = await this.resourceLookup(id, revision, connection => connection.checkResource(text));
    // The pasted text may hold a share token or other query values, so the refusal does not repeat it.
    if (!resource || !qualified(plugin, resource.id)) {
      throw new AppError(`访问不到这个${kind.label}：链接或 ID 不对，或这个连接没有权限`);
    }
    if (resource.id.length > APP_RESOURCE_LIMIT) throw new AppError(`${kind.label}标识超过 ${APP_RESOURCE_LIMIT} 字，无法保存授权`);
    return resource;
  }

  /**
   * The ids the plugin's check does not resolve to exactly themselves. Only an answer about the resource itself
   * (refused, missing, malformed) counts against one id; an expired login, an outage or a rate limit stops the whole
   * save with its own reason, so a passing failure never reads as "cannot open".
   */
  private async unopened(
    plugin: AnyConnectorPlugin,
    connection: ConnectorConnection,
    ids: readonly string[]
  ): Promise<{ refused: string[]; opened: ConnectorResource[] }> {
    const refused: string[] = [];
    const opened: ConnectorResource[] = [];
    for (const resource of ids) {
      const found = await connection.checkResource(resource).catch(error => {
        if (error instanceof ConnectorError && REFUSALS.has(error.kind)) return undefined;
        throw error;
      });
      if (found?.id !== resource || !qualified(plugin, found.id)) refused.push(resource);
      else opened.push(found);
    }
    return { refused, opened };
  }

  /**
   * Only resources the connection can actually see may be granted; an empty list revokes access. An id the list
   * does not show is granted only when the plugin's check resolves it to exactly that id; ids this Bot already has
   * are not checked again, so narrowing a grant works while the service is down or the token has lapsed.
   * `expected`, when given, is the grant the caller last saw: a different current grant is refused rather than lost.
   */
  async setGrant(
    botId: string, id: string, resources: readonly string[], expected?: readonly string[], revision?: number,
  ): Promise<string[]> {
    const plugin = this.plugin(id);
    this.checkRevision(id, revision, '连接已更新，请刷新后重新核对授权');
    const wanted = [...new Set(resources)];
    const before = new Set(this.grant(botId, id));
    const account = this.installed(id)?.account.login;
    const binding = this.installed(id)?.connectionRevision;
    if (wanted.length > MAX_GRANTED_RESOURCES) throw new AppError(`最多选择 ${MAX_GRANTED_RESOURCES} 个${plugin.manifest.resource.label}`);
    if (!wanted.every(resource => qualified(plugin, resource))) {
      const kinds = resourceKinds(plugin);
      throw new AppError(`${plugin.manifest.resource.label}应以 ${kinds.map(kind => `${kind}:`).join('、')} 开头`);
    }
    const added = wanted.filter(resource => !before.has(resource));
    const found = new Map<string, string>();
    if (added.length) {
      if (this.checking.has(id)) throw new AppError('上一次保存正在检查，请稍候再试', 409);
      this.checking.add(id);
      try {
        const opened = await this.resourceLookup(id, revision,
          connection => this.assertOpenable(plugin, botId, added, connection), STALE_GRANT);
        for (const resource of opened) found.set(resource.id, resource.name);
      } finally {
        this.checking.delete(id);
      }
    }
    // Checked after the await and right before the write, so nothing can change the grant in between. A resource
    // revoked while this save was checking would otherwise come back without ever being checked.
    if (this.installed(id)?.connectionRevision !== binding) throw new AppError(STALE_GRANT, 409);
    const current = this.grant(botId, id);
    const unchecked = wanted.some(resource => before.has(resource) && !current.includes(resource));
    // A reconnect to another account during the check removed the grants; what was checked was the old account's.
    const moved = this.installed(id)?.account.login !== account;
    if (unchecked || moved || (expected && !sameSet(expected, current))) throw new AppError(STALE_GRANT, 409);
    // Any id this save saw in the host's own list or check takes that (current) name; others keep their saved one.
    // Ids are free text for some connectors (a WeCom group name), so a saved title is read only as an own property.
    const previous = this.grantView(botId, id).titles;
    const titles = Object.fromEntries(wanted.flatMap(resource => {
      const saved = Object.hasOwn(previous, resource) ? previous[resource] : undefined;
      const title = (found.get(resource) || saved || '').trim();
      return title ? [[resource, clip(title, GRANT_TITLE_CHARACTERS)[0]] as const] : [];
    }));
    const grant: ConnectorGrant = { botId, connectorId: id, resources: wanted, titles, updatedAt: new Date().toISOString() };
    this.store.transaction(() => {
      this.store.put(CONNECTOR_GRANT, grantId(botId, id), grant);
      if (current.some(resource => (resource.startsWith('page:') || resource === 'account:meetings') && !wanted.includes(resource))) {
        this.invalidateDocuments(id, botId);
      }
      const unresolved = this.store.listWhere<ExternalAction>('external-action', {
        botId, status: ['sending', 'outcome_unknown'],
      });
      for (const action of unresolved) {
        if (action.connectorId !== id || wanted.includes(action.repo)) continue;
        this.store.put('external-action', action.actionId, { ...action, reconciliationRevoked: true });
      }
    });
    return wanted;
  }

  /** Throws unless every wanted id is listed or opens; returns every resource it read, for their titles. */
  private async assertOpenable(
    plugin: AnyConnectorPlugin,
    botId: string,
    wanted: readonly string[],
    connection: ConnectorConnection
  ): Promise<ConnectorResource[]> {
    const id = plugin.manifest.id;
    const missing = new Set(wanted);
    const found: ConnectorResource[] = [];
    // One exact lookup also works for a repository that is missing from the user's first ten pages.
    // For a bulk selection start with the list. Look up misses separately only when that can find more items.
    const direct = wanted.length === 1 && plugin.checkResource && plugin.manifest.resource.exactLookup;
    const scan: ConnectorGrantScan = {};
    for (let page = 1; !direct && page <= GRANT_CHECK_PAGES && missing.size; page++) {
      const result = await connection.listResources(page, scan);
      // Every listed item is kept, not only the missing ones, so kept grants get their current names too.
      found.push(...result.items);
      for (const item of result.items) missing.delete(item.id);
      if (!result.hasMore) break;
    }
    let refused = [...missing];
    if (plugin.checkResource && !scan.listOnlyReason) {
      const granted = new Set(this.grant(botId, id));
      const checked = await this.unopened(plugin, connection, refused.filter(resource => !granted.has(resource)));
      refused = checked.refused;
      found.push(...checked.opened);
    }
    if (refused.length) throw new AppError(scan.listOnlyReason ?? `令牌访问不到：${refused.join('、')}`);
    return found;
  }
}
