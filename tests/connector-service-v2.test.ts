import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { connect as connectTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asRecord,
  asString,
  ConnectorError,
  resourceParameter,
  type AnyConnectorPlugin,
  type ConnectorPlugin,
  type ImapConnectorPlugin,
} from '../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import { APP_TOKEN_REFRESH_MARGIN_MS, ConnectorService, GRANT_TITLE_CHARACTERS } from '../src/connectors/framework/service.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';
import { FakeImap, PASSWORD } from './fixtures/fake-imap.js';
import { processPlugin } from './fixtures/process-connector.js';

const APP_SECRET = 'app-secret-xyz';
const TOKEN_LIFETIME_SECONDS = 7200;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A Feishu-like service: app id and secret buy a token; the API accepts only the newest token unless told to refuse. */
class AppService {
  exchanges = 0;
  revokeNext = false;
  refuseAll = false;
  fetch: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === '/auth') {
      const body = asRecord(JSON.parse(String(init?.body)));
      if (body.app_secret !== APP_SECRET) return json({ code: 10014, msg: 'bad secret' });
      this.exchanges++;
      return json({ code: 0, tenant_access_token: `t-${this.exchanges}`, expire: TOKEN_LIFETIME_SECONDS });
    }
    const auth = new Headers(init?.headers).get('authorization');
    if (this.refuseAll || auth !== `Bearer t-${this.exchanges}`) return json({}, 401);
    if (this.revokeNext) {
      this.revokeNext = false;
      return json({}, 401);
    }
    if (url.pathname === '/me') return json({ name: 'Dailybot 应用' });
    return json({ items: [{ chat_id: 'oc_1', name: '周会群' }] });
  };
}

const appPlugin: ConnectorPlugin = {
  manifest: {
    id: 'app',
    name: 'App',
    description: '应用凭据',
    version: 1,
    apiBase: 'https://open.app.test',
    auth: {
      kind: 'app_credentials',
      fields: [
        { key: 'app_id', label: 'App ID', sensitive: false, required: true },
        { key: 'app_secret', label: 'App Secret', sensitive: true, required: true },
      ],
      tokenField: 'app_secret',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      tokenUrl: 'https://open.app.test/apps',
      scopesHint: '',
      async exchange(fields, http) {
        const body = asRecord(await http.sendJson('POST', '/auth', { app_id: fields.app_id, app_secret: fields.app_secret }));
        if (body.code !== 0) throw new ConnectorError('needs_reauth', 'App ID 或 App Secret 不正确');
        return { token: asString(body.tenant_access_token), expiresInSeconds: Number(body.expire) };
      },
    },
    resource: { kind: 'chat', label: '群' },
  },
  verify: async http => ({ login: asString(asRecord(await http.getJson('/me')).name) }),
  listResources: async http => {
    const items = (asRecord(await http.getJson('/chats')).items as unknown[]).map(value => {
      const chat = asRecord(value);
      return { id: asString(chat.chat_id), name: asString(chat.name), private: true, url: '' };
    });
    return { items, hasMore: false };
  },
  readTools: [],
  writeTools: [],
};

const imapPlugin: ImapConnectorPlugin = {
  transport: 'imap',
  manifest: {
    id: 'mail',
    name: 'Mail',
    description: '邮件',
    version: 1,
    auth: {
      kind: 'token',
      fields: [
        { key: 'host', label: '服务器', sensitive: false, required: true },
        { key: 'port', label: '端口', sensitive: false, required: true },
        { key: 'user', label: '账号', sensitive: false, required: true },
        { key: 'password', label: '应用专用密码', sensitive: true, required: true },
      ],
      tokenField: 'password',
      tokenUrl: 'https://mail.test/app-passwords',
      scopesHint: '',
    },
    imap: { hostField: 'host', portField: 'port', userField: 'user' },
    resource: { kind: 'mailbox', label: '邮箱文件夹' },
  },
  verify: async imap => ({ login: (await imap.command(['SEARCH ALL'])).toString().trim() }),
  listResources: async () => ({ items: [{ id: 'INBOX', name: '收件箱', private: true, url: '' }], hasMore: false }),
  readTools: [],
  writeTools: [],
};

let dir: string;
let store: ProductStore;
let secrets: FileCredentials;
let clock: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connectors-v2-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  secrets = new FileCredentials(join(dir, 'connector-credentials.json'), '连接器凭据无法读取');
  clock = Date.parse('2026-10-22T12:00:00Z');
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('connector contract v2 · app credentials', () => {
  const open = (service: AppService, plugins: readonly AnyConnectorPlugin[] = [appPlugin]) =>
    new ConnectorService(store, secrets, plugins, service.fetch, { now: () => clock });

  it('exchanges the app secret once, keeps the secret out of the install and reuses the token', async () => {
    const service = new AppService();
    const connectors = open(service);
    expect(await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET })).toEqual({ login: 'Dailybot 应用' });
    await connectors.resources('app', 1);
    await connectors.resources('app', 1);
    expect(service.exchanges).toBe(1);
    expect(store.get('connector-install', 'app')).toMatchObject({ settings: { app_id: 'cli_1' } });
    expect(JSON.stringify(store.list('connector-install'))).not.toContain(APP_SECRET);
    expect(JSON.stringify(connectors.catalog())).not.toContain(APP_SECRET);
    expect(await readFile(join(dir, 'connector-credentials.json'), 'utf8')).toContain(APP_SECRET);
  });

  it('exchanges again shortly before the token expires', async () => {
    const service = new AppService();
    const connectors = open(service);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    clock += TOKEN_LIFETIME_SECONDS * 1000 - APP_TOKEN_REFRESH_MARGIN_MS;
    await connectors.resources('app', 1);
    expect(service.exchanges).toBe(2);
  });

  it('after a 401 exchanges once and retries; a second 401 asks for re-entry', async () => {
    const service = new AppService();
    const connectors = open(service);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    service.revokeNext = true;
    expect((await connectors.resources('app', 1)).items.map(item => item.id)).toEqual(['oc_1']);
    expect(service.exchanges).toBe(2);
    service.refuseAll = true;
    await expect(connectors.resources('app', 1)).rejects.toThrow('令牌无效或已过期');
    expect(service.exchanges).toBe(3);
    expect(connectors.catalog()[0].install?.status).toBe('needs_reauth');
  });

  it('a refused secret saves nothing, and a required plain field must be filled', async () => {
    const connectors = open(new AppService());
    await expect(connectors.install('app', { app_id: 'cli_1', app_secret: 'wrong' })).rejects.toThrow('App Secret 不正确');
    await expect(connectors.install('app', { app_secret: APP_SECRET })).rejects.toThrow('请填写App ID');
    expect(connectors.catalog()[0].install).toBeUndefined();
    expect(await secrets.read('app')).toBeUndefined();
  });

  it('refuses to register a plugin whose form has a secret other than its one token field', () => {
    const extra = { key: 'encrypt_key', label: 'Encrypt Key', sensitive: true, required: false };
    const twoSecrets: ConnectorPlugin = {
      ...appPlugin,
      manifest: { ...appPlugin.manifest, auth: { ...appPlugin.manifest.auth, fields: [...appPlugin.manifest.auth.fields, extra] } },
    };
    expect(() => open(new AppService(), [twoSecrets])).toThrow('Encrypt Key');
    const local = { ...processPlugin.manifest.auth, fields: [extra] };
    expect(() => open(new AppService(), [{ ...processPlugin, manifest: { ...processPlugin.manifest, auth: local } }]))
      .toThrow('Encrypt Key');
  });

  it('names a tool resource argument after its kind', () => {
    expect(resourceParameter(appPlugin, {})).toBe('chat');
    expect(resourceParameter(appPlugin, { resource: 'page' })).toBe('page');
  });
});

describe('connector contract v2 · local process', () => {
  const open = () => new ConnectorService(store, secrets, [processPlugin], fetch, { stateDir: join(dir, 'connector-state') });

  it('runs the program in a private state directory that is also its HOME, without the host environment', async () => {
    process.env.DAILYBOT_TEST_LEAK = 'host-secret';
    try {
      const connectors = open();
      const stateDir = join(dir, 'connector-state', 'local');
      expect(await connectors.install('local', {})).toEqual({ login: stateDir, principalKey: `local:${stateDir}` });
      expect((await stat(stateDir)).mode & 0o777).toBe(0o700);
      const result = await connectors.read('local', 'local_env', { chat: 'chat:1' }, 'chat:1');
      expect(result.items[0]).toMatchObject({
        cwd: expect.stringContaining('connector-state'),
        args: ['chat:1'],
        env: { HOME: stateDir, TMPDIR: join(stateDir, 'tmp'), DAYUAN_STATE_DIR: stateDir },
      });
      expect(JSON.stringify(result)).not.toContain('host-secret');
    } finally {
      delete process.env.DAILYBOT_TEST_LEAK;
    }
  });

  it('takes a program path only as an absolute path, and uninstalling removes its login state', async () => {
    const connectors = open();
    await expect(connectors.install('local', { program: 'node' })).rejects.toThrow('完整路径');
    await connectors.install('local', { program: process.execPath });
    await connectors.uninstall('local');
    await expect(stat(join(dir, 'connector-state', 'local'))).rejects.toThrow();
  });

  it('a first install whose check fails leaves no state directory behind; a failed re-check keeps the login', async () => {
    const connectors = open();
    const stateDir = join(dir, 'connector-state', 'local');
    await expect(connectors.install('local', { program: join(dir, 'missing-program') })).rejects.toThrow('找不到连接器程序');
    await expect(stat(stateDir)).rejects.toThrow();
    await connectors.install('local', {});
    await expect(connectors.install('local', { program: join(dir, 'missing-program') })).rejects.toThrow('找不到连接器程序');
    expect((await stat(stateDir)).isDirectory()).toBe(true);
  });

  it('a first install whose check fails keeps a state directory the user already logged in to', async () => {
    const connectors = open();
    const stateDir = join(dir, 'connector-state', 'local');
    // The user logs the program in from a terminal before connecting it, so the login is already there.
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'login.json'), '{}');
    await expect(connectors.install('local', { program: join(dir, 'missing-program') })).rejects.toThrow('找不到连接器程序');
    expect((await stat(join(stateDir, 'login.json'))).isFile()).toBe(true);
  });

  it('a plugin with several resource kinds may only grant ids qualified as <kind>:<id>', async () => {
    const loose = { ...processPlugin, listResources: async () => ({
      items: [{ id: 'chat:1', name: '周会群', private: true, url: '' }, { id: '1', name: '没有种类', private: true, url: '' }],
      hasMore: false,
    }) };
    const connectors = new ConnectorService(store, secrets, [loose], fetch, { stateDir: join(dir, 'connector-state') });
    await connectors.install('local', {});
    await expect(connectors.setGrant('bot-1', 'local', ['1'])).rejects.toThrow('chat:、page:');
    expect(await connectors.setGrant('bot-1', 'local', ['chat:1'])).toEqual(['chat:1']);
  });
});

describe('connector contract v2 · grant by link or id', () => {
  const SHARED = { id: 'oc_2', name: '共享来的群', private: true, url: 'https://open.app.test/chat/oc_2' };
  const clients: object[] = [];
  // oc_2 is not in the app's chat list but the connection can open it, like a Feishu document shared to the app.
  const linkPlugin: ConnectorPlugin = {
    ...appPlugin,
    checkResource: async (http, input) => {
      clients.push(http);
      await http.getJson('/me');
      return input === 'oc_2' || input === SHARED.url ? SHARED : undefined;
    },
  };
  const open = (plugin: AnyConnectorPlugin) => new ConnectorService(store, secrets, [plugin], new AppService().fetch);

  it('resolves a pasted link to the canonical id and grants it although the list does not show it', async () => {
    clients.length = 0;
    const connectors = open(linkPlugin);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    expect(await connectors.checkResource('app', `  ${SHARED.url} `)).toEqual(SHARED);
    expect(await connectors.setGrant('bot-1', 'app', ['oc_1', 'oc_2'])).toEqual(['oc_1', 'oc_2']);
    expect(connectors.grant('bot-1', 'app')).toEqual(['oc_1', 'oc_2']);
    // The grant stores what the check resolved to, never the link itself.
    await expect(connectors.setGrant('bot-1', 'app', [SHARED.url])).rejects.toThrow('令牌访问不到');
    // The check gets the read-only client: it cannot send.
    expect(clients.every(client => !('sendJson' in client))).toBe(true);
  });

  it('keeps the listed or checked title next to each granted id, clipped, and keeps it when the grant narrows', async () => {
    const long = { ...SHARED, name: '长'.repeat(GRANT_TITLE_CHARACTERS + 20) };
    const titled: ConnectorPlugin = { ...linkPlugin, checkResource: async (_http, input) => (input === 'oc_2' ? long : undefined) };
    const connectors = open(titled);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    await connectors.setGrant('bot-1', 'app', ['oc_1', 'oc_2']);
    const { resources, titles } = connectors.grantView('bot-1', 'app');
    expect(resources).toEqual(['oc_1', 'oc_2']);
    expect(titles.oc_1).toBe('周会群');
    expect(Array.from(titles.oc_2)).toHaveLength(GRANT_TITLE_CHARACTERS + 1);
    expect(titles.oc_2.endsWith('…')).toBe(true);
    // Narrowing asks the service nothing, yet the remaining grant still has its title; a dropped id loses its own.
    const down = new ConnectorService(store, secrets, [titled], async () => new Response('', { status: 502 }));
    await down.setGrant('bot-1', 'app', ['oc_2']);
    expect(down.grantView('bot-1', 'app').titles).toEqual({ oc_2: titles.oc_2 });
    expect(down.grantsFor('bot-1')[0].titles).toEqual({ oc_2: titles.oc_2 });
  });

  it('refreshes kept ids\' titles from the list a save already reads: an untitled or renamed grant gets the current name', async () => {
    const connectors = open(linkPlugin);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    const updatedAt = new Date().toISOString();
    store.put('connector-grant', 'bot-1:app', { botId: 'bot-1', connectorId: 'app', resources: ['oc_1'], updatedAt });
    await connectors.setGrant('bot-1', 'app', ['oc_1', 'oc_2']);
    expect(connectors.grantView('bot-1', 'app').titles).toEqual({ oc_1: '周会群', oc_2: SHARED.name });
    const titles = { oc_1: '旧名' };
    store.put('connector-grant', 'bot-2:app', { botId: 'bot-2', connectorId: 'app', resources: ['oc_1'], titles, updatedAt });
    await connectors.setGrant('bot-2', 'app', ['oc_1', 'oc_2']);
    expect(connectors.grantView('bot-2', 'app').titles.oc_1).toBe('周会群');
  });

  it('treats ids named like object properties as plain ids, never reading a title off the prototype', async () => {
    const names = ['constructor', 'toString', '__proto__'];
    const plain: ConnectorPlugin = {
      ...appPlugin,
      checkResource: async (_http, input) =>
        (names.includes(input) ? { id: input, name: `群 ${input}`, private: true, url: '' } : undefined),
    };
    const connectors = open(plain);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    const updatedAt = new Date().toISOString();
    store.put('connector-grant', 'bot-1:app', { botId: 'bot-1', connectorId: 'app', resources: ['toString'], updatedAt });
    expect(await connectors.setGrant('bot-1', 'app', names)).toEqual(names);
    const { titles } = connectors.grantView('bot-1', 'app');
    expect(Object.entries(titles)).toEqual([['constructor', '群 constructor'], ['__proto__', '群 __proto__']]);
    expect(Object.getPrototypeOf(titles)).toBe(Object.prototype);
    // Narrowing reads only saved titles: toString has none of its own, so it stays untitled.
    expect(await connectors.setGrant('bot-1', 'app', ['toString', 'constructor'])).toEqual(['toString', 'constructor']);
    expect(Object.entries(connectors.grantView('bot-1', 'app').titles)).toEqual([['constructor', '群 constructor']]);
  });

  it('a grant checked against one account is not saved once the connection moved to another', async () => {
    let login = '账号 A';
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let checked = () => {};
    const started = new Promise<void>(resolve => { checked = resolve; });
    const switching: ConnectorPlugin = {
      ...appPlugin,
      verify: async () => ({ login }),
      checkResource: async () => {
        checked();
        await gate;
        return SHARED;
      },
    };
    const connectors = open(switching);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    const saving = expect(connectors.setGrant('bot-1', 'app', ['oc_2'])).rejects.toThrow('授权已在别处修改');
    await started;
    login = '账号 B';
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    release();
    await saving;
    expect(connectors.grant('bot-1', 'app')).toEqual([]);
  });

  it('a check that fails for a passing reason stops the save with that reason, not as a refusal', async () => {
    const busy: ConnectorPlugin = {
      ...appPlugin,
      checkResource: async () => {
        throw new ConnectorError('rate_limited', '请求太频繁，服务暂时限流，请稍后再试');
      },
    };
    const connectors = open(busy);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    await expect(connectors.setGrant('bot-1', 'app', ['oc_1', 'oc_9'])).rejects.toThrow('稍后再试');
    await expect(connectors.setGrant('bot-1', 'app', ['oc_1', 'oc_9'])).rejects.not.toThrow('令牌访问不到');
    expect(connectors.grant('bot-1', 'app')).toEqual([]);
  });

  it('refuses what the connection cannot open, and saves nothing', async () => {
    const connectors = open(linkPlugin);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    // The pasted text may carry a share token in its query, so the refusal never repeats it.
    const pasted = 'https://open.app.test/chat/oc_9?share_token=s3cret';
    await expect(connectors.checkResource('app', pasted)).rejects.toThrow('访问不到这个群');
    await expect(connectors.checkResource('app', pasted)).rejects.not.toThrow('s3cret');
    await expect(connectors.setGrant('bot-1', 'app', ['oc_1', 'oc_9'])).rejects.toThrow('令牌访问不到：oc_9');
    expect(connectors.grant('bot-1', 'app')).toEqual([]);
    await expect(connectors.checkResource('app', ' ')).rejects.toThrow('请粘贴链接或 ID');
  });

  it('a plugin without checkResource still grants only what it lists', async () => {
    const connectors = open(appPlugin);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    await expect(connectors.checkResource('app', 'oc_2')).rejects.toThrow('只能从列表里选择');
    await expect(connectors.setGrant('bot-1', 'app', ['oc_2'])).rejects.toThrow('令牌访问不到：oc_2');
    expect(await connectors.setGrant('bot-1', 'app', ['oc_1'])).toEqual(['oc_1']);
  });

  it('with several kinds, a checked resource must still be a <kind>:<id>', async () => {
    const checked = { ...processPlugin, checkResource: async (_client: unknown, input: string) =>
      ['page:9', '9'].includes(input) ? { id: input, name: '共享来的文档', private: true, url: '' } : undefined };
    const connectors = new ConnectorService(store, secrets, [checked], fetch, { stateDir: join(dir, 'connector-state') });
    await connectors.install('local', {});
    await expect(connectors.checkResource('local', '9')).rejects.toThrow('访问不到这个群');
    await expect(connectors.setGrant('bot-1', 'local', ['9'])).rejects.toThrow('chat:、page:');
    expect(await connectors.checkResource('local', 'page:9')).toMatchObject({ id: 'page:9' });
    expect(await connectors.setGrant('bot-1', 'local', ['chat:1', 'page:9'])).toEqual(['chat:1', 'page:9']);
    // Writability is per kind: the write tool names chats, so the granted page is read-only.
    expect(connectors.grantView('bot-1', 'local').writable).toEqual(['chat:1']);
    expect(connectors.grantsFor('bot-1')[0].writable).toEqual(['chat:1']);
  });

  it('saving checks only ids it has not granted yet, and names every one it cannot open', async () => {
    const asked: string[] = [];
    const counting: ConnectorPlugin = {
      ...appPlugin,
      checkResource: async (_http, input) => {
        asked.push(input);
        if (input === 'oc_x') throw new ConnectorError('forbidden', '机器人不在这个群里');
        return input === 'oc_2' ? SHARED : undefined;
      },
    };
    const connectors = open(counting);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    await connectors.setGrant('bot-1', 'app', ['oc_2']);
    expect(asked).toEqual(['oc_2']);
    expect(await connectors.setGrant('bot-1', 'app', ['oc_2', 'oc_1'])).toEqual(['oc_2', 'oc_1']);
    expect(asked).toEqual(['oc_2']);
    // One refusal does not hide the others: every id that cannot be opened is listed, and nothing is saved.
    await expect(connectors.setGrant('bot-1', 'app', ['oc_2', 'oc_x', 'oc_9'])).rejects.toThrow('令牌访问不到：oc_x、oc_9');
    expect(connectors.grant('bot-1', 'app')).toEqual(['oc_2', 'oc_1']);
  });

  it('refuses a second save for the same connection while one is still checking', async () => {
    let release = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const slow: ConnectorPlugin = {
      ...appPlugin,
      checkResource: async (_http, input) => {
        await gate;
        return input === 'oc_2' ? SHARED : undefined;
      },
    };
    const connectors = open(slow);
    await connectors.install('app', { app_id: 'cli_1', app_secret: APP_SECRET });
    const first = connectors.setGrant('bot-1', 'app', ['oc_2']);
    await expect(connectors.setGrant('bot-2', 'app', ['oc_2'])).rejects.toThrow('正在检查');
    release();
    expect(await first).toEqual(['oc_2']);
    expect(await connectors.setGrant('bot-2', 'app', ['oc_1'])).toEqual(['oc_1']);
  });
});

describe('connector contract v2 · imap', () => {
  let server: FakeImap;
  afterEach(() => server.close());

  it('keeps the password in the credential file and the host, port and account in the install', async () => {
    server = new FakeImap();
    const port = String(await server.listen());
    const connectors = new ConnectorService(store, secrets, [imapPlugin], fetch, {
      // Every host reaches the fake server, so the same mailbox can be reconnected under another server name.
      connectSocket: ({ port: to }) => connectTcp(to, '127.0.0.1'),
    });
    const fields = { host: '127.0.0.1', port, user: 'me@example.com', password: PASSWORD };
    await expect(connectors.install('mail', { ...fields, port: '99999' })).rejects.toThrow('端口');
    // The account shown and compared on reconnect is the mailbox the user typed, so another mailbox drops old grants.
    expect(await connectors.install('mail', fields)).toEqual({ login: 'me@example.com · 127.0.0.1' });
    expect(store.get('connector-install', 'mail')).toMatchObject({ settings: { host: '127.0.0.1', port, user: 'me@example.com' } });
    expect(JSON.stringify(store.list('connector-install'))).not.toContain(PASSWORD);
    await expect((await connectors.connection('mail')).send('anything', {}, 'INBOX', 'm')).rejects.toThrow('没有该写入操作');
    expect(await connectors.setGrant('bot-1', 'mail', ['INBOX'])).toEqual(['INBOX']);
    await connectors.install('mail', fields);
    expect(connectors.grant('bot-1', 'mail')).toEqual(['INBOX']);
    await connectors.install('mail', { ...fields, host: 'imap.other.test' });
    expect(connectors.grant('bot-1', 'mail')).toEqual([]);
  });
});

describe('connector contract v2 · stored data', () => {
  it('reads a v1 install record, which has no settings', async () => {
    const service = new AppService();
    await secrets.modify('app', async () => ({ type: 'api_key', key: APP_SECRET }));
    store.put('connector-install', 'app', {
      connectorId: 'app',
      account: { login: 'Dailybot 应用' },
      status: 'connected',
      manifestVersion: 1,
      installedAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    });
    const connectors = new ConnectorService(store, secrets, [appPlugin], service.fetch);
    expect((await connectors.resources('app', 1)).items).toHaveLength(1);
  });
});
