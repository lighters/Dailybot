import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DISCONNECT_PENDING, type ActionProposal } from '../src/contracts/domain';
import type { LoginView } from '../src/connectors/framework/login';
import type { ConnectorCatalogEntry } from '../src/connectors/framework/service';
import { connectorUsable, emptyListNote, grantLine, grantTitle, pickerRows, ResourcePicker } from '../web/src/BotConnectors';
import { ConnectorSettingsView, connectorStatus } from '../web/src/ConnectorSettings';
import { ApiError } from '../web/src/api';
import { grantRecovery } from '../web/src/connector-catalog';
import { ProposalCard } from '../web/src/ProposalCard';
import { settingsSectionFromHash } from '../web/src/settings-hash';

const github: ConnectorCatalogEntry = {
  id: 'github', name: 'GitHub', description: '代码仓库', resourceLabel: '仓库', writable: true,
  fields: [{ key: 'token', label: '个人访问令牌', sensitive: true, required: true }],
  tokenUrl: 'https://github.com/settings/personal-access-tokens/new', scopesHint: 'Issues 读写',
  pastable: false,
};
const connected: ConnectorCatalogEntry = {
  ...github, install: { account: { login: 'octo' }, status: 'connected', installedAt: '2026-10-20T00:00:00Z' },
};
const noop = () => {};
const IDLE: LoginView = { state: 'idle', qr: false, qrVersion: 0 };
const wecom: ConnectorCatalogEntry = {
  id: 'wecom', name: '企业微信', description: '企业微信 CLI', resourceLabel: '会话、文档或邮箱',
  fields: [{ key: 'program', label: 'wecom-cli 程序路径（可选）', sensitive: false, required: false }],
  tokenUrl: 'https://github.com/WecomTeam/wecom-cli', scopesHint: '需要先安装官方企业微信 CLI。', writable: true, pastable: false,
  login: {
    stateDir: '/data/connector-state/wecom',
    terminal: 'WECOM_CLI_CONFIG_DIR=/data/connector-state/wecom wecom-cli auth init',
  },
};

describe('connector settings', () => {
  function editing(entry: ConnectorCatalogEntry, login = IDLE) {
    return renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [entry], editing: entry.id, busy: false, error: '', login,
      onEdit: noop, onInstall: noop, onUninstall: noop, onLogin: noop, onCancelLogin: noop,
    }));
  }

  it('warns about pending operations and scoped work only when replacing an existing connection', () => {
    expect(editing(github)).not.toContain('settings-warning');
    expect(editing(wecom)).not.toContain('settings-warning');
    const form = editing(connected);
    expect(form).toContain('待确认操作将失效');
    expect(form).toContain('所有助手');
    expect(form).toContain('相关计划可能暂停');
    expect(form).toContain('重新选择草稿和计划');
    expect(form.indexOf('settings-warning')).toBeLessThan(form.indexOf('验证并连接'));
    expect(editing({ ...connected, writable: false })).not.toContain('待确认操作将失效');
  });

  it('keeps the impact visible before and during a QR account change, including recovery after an expired scan', () => {
    const entry = { ...wecom, install: { ...connected.install!, status: 'needs_reauth' as const } };
    const ready = editing(entry, { state: 'done', qr: false, qrVersion: 1 });
    expect(ready).toContain('授权已失效');
    expect(ready).not.toContain('>已连接<');
    expect(ready).toContain('原账号扫码');
    expect(ready).toContain('扫码登录');
    const waiting = editing(entry, { state: 'waiting_for_scan', qr: true, qrVersion: 2 });
    expect(waiting).toContain('所有助手');
    expect(waiting).toContain('待确认操作将失效');
    expect(waiting).toContain('connector-login-qr');
    expect(waiting.indexOf('settings-warning')).toBeLessThan(waiting.indexOf('connector-login-qr'));
    expect(editing({ ...github, install: entry.install })).toContain('原账号的凭据');
  });

  it('shows a rejected credential beside its own form, before the next connector', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [github, wecom], editing: 'github', busy: false, errorConnectorId: 'github',
      error: '令牌无效或已过期，请在设置 → 连接里重新填写',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    const row = html.slice(html.indexOf('>GitHub<'), html.indexOf('>企业微信<'));
    expect(row).toContain('role="alert"');
    expect(row).toContain('令牌无效或已过期，请重新填写后验证');
    expect(row.indexOf('令牌无效或已过期')).toBeLessThan(row.indexOf('验证并连接'));
    expect(html.match(/令牌无效或已过期/gu)).toHaveLength(1);
  });

  it('says whether each connector is connected, and to whom', () => {
    expect(connectorStatus(github)).toEqual({ text: '未连接', state: 'disconnected' });
    expect(connectorStatus(connected)).toEqual({ text: '已连接 · octo', state: 'connected' });
    expect(connectorStatus({ ...connected, install: { ...connected.install!, status: 'needs_reauth' } }).state).toBe('needs_reauth');
  });

  it('points assistants with expired token and QR grants to the matching action in 应用连接', () => {
    const install = { ...connected.install!, status: 'needs_reauth' as const };
    const grants = { resources: [], titles: {}, writable: [] };
    expect(grantLine({ ...github, install }, grants)).toContain('设置 → 应用连接里重新填写');
    expect(grantLine({ ...wecom, install }, grants)).toContain('设置 → 应用连接里重新连接');
  });

  // Independent review of #79: a disconnect a start could not finish is neither connected nor needing a new token.
  it('says a disconnect is unfinished and keeps 断开 at hand to retry it', () => {
    const pending: ConnectorCatalogEntry = { ...connected, install: { ...connected.install!, disconnectPending: true } };
    expect(connectorStatus(pending)).toEqual({ text: DISCONNECT_PENDING, state: 'pending' });
    expect(grantLine(pending, { resources: ['acme/widgets'], titles: {}, writable: [] })).toBe(DISCONNECT_PENDING);
    // Only the application settings link can resolve a pending disconnect.
    expect(connectorUsable(pending)).toBe(false);
    expect(connectorUsable(connected)).toBe(true);
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [pending], busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toContain(DISCONNECT_PENDING);
    expect(html).toContain('>断开<');
    expect(html).not.toContain('已连接');
  });

  it('shows a readable account name and asks QR accounts to reconnect instead of retyping a key', () => {
    const installed: ConnectorCatalogEntry = {
      ...wecom,
      install: { account: { login: 'opaque-id', name: '测试账号' }, status: 'connected', installedAt: '2026-10-23' },
    };
    expect(connectorStatus(installed).text).toBe('已连接 · 测试账号');
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [installed], busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toContain('>更换账号<');
    expect(html).not.toContain('重新填写');
    expect(connectorStatus({ ...installed, install: { ...installed.install!, status: 'needs_reauth' } }).text)
      .toBe('授权已失效或权限不足，请重新连接');
  });

  it('asks for the token in a masked field with where to create it', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [github], editing: 'github', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('去获取密钥');
    expect(html).toContain('Issues 读写');
  });

  it('words the shared copy for every kind of app, not only code repositories', () => {
    const notion: ConnectorCatalogEntry = { ...connected, id: 'notion', name: 'Notion', resourceLabel: '页面' };
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [connected, notion], busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    for (const word of ['能读写哪些仓库', 'issue', '更换令牌']) expect(html).not.toContain(word);
    expect(html).toContain('重新填写');
    expect(connectorStatus({ ...connected, install: { ...connected.install!, status: 'needs_reauth' } }).text).not.toContain('令牌');
  });

  it('offers a QR login for a local program, with its real state directory and the terminal fallback', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toContain('>扫码登录<');
    // The terminal route is folded away, and the state directory appears once, inside its command.
    expect(html).toMatch(/<details[^>]*><summary>高级设置与诊断<\/summary>/);
    const advanced = html.match(/<details class="connector-terminal">[\s\S]*?<\/details>/u)?.[0] ?? '';
    expect(advanced).toContain('wecom-cli 程序路径');
    expect(advanced).toContain('已在终端登录，验证');
    expect(html.replace(advanced, '')).not.toContain('已在终端登录，验证');
    expect(html).toContain('WECOM_CLI_CONFIG_DIR=/data/connector-state/wecom wecom-cli auth init');
    expect(html.match(/\/data\/connector-state\/wecom/g)).toHaveLength(1);
    // Checking a terminal login is named as such, not as a second way to connect.
    expect(html).toContain('已在终端登录，验证');
    expect(html).not.toContain('验证并连接');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('安装并继续');
    // One 取消, which closes the form.
    expect(html.match(/>取消</g)).toHaveLength(1);
  });

  it('keeps the focused QR start button focusable while its start request is pending', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: true, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toMatch(/<button[^>]*aria-disabled="true"[^>]*>扫码登录<\/button>/);
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>扫码登录<\/button>/);
  });

  it('shows that the scan request is starting beside the focused button', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: true, error: '', loginRequest: 'starting',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toMatch(/<form[^>]*>[\s\S]*<p[^>]*role="status"[^>]*>正在准备扫码登录…<\/p>[\s\S]*>扫码登录<\/button>/);
  });

  it('asks for permission to download the official component and continue to the QR before installing', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: false, error: '',
      wecomSetupConfirmation: { onConfirm: noop, onCancel: noop },
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    const dialog = html.match(/<section[^>]*role="alertdialog"[\s\S]*?<\/section>/u)?.[0] ?? '';
    expect(dialog).toContain('安装企业微信连接组件？');
    expect(dialog).toContain('下载官方 wecom-cli');
    expect(dialog).toContain('安装到应用数据目录');
    expect(dialog).toContain('用手机扫码确认');
    expect(dialog).toMatch(/<button[^>]*\sautofocus=""[^>]*>取消<\/button>[\s\S]*>安装并继续<\/button>/iu);
  });

  it('announces installation progress and offers to close the form while setup continues', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: true, error: '', loginRequest: 'installing',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>正在下载安装企业微信连接组件…<\/p>/u);
    expect(html).toMatch(/>关闭<\/button>/u);
    expect(html).not.toContain('>扫码登录</button>');
    expect(html).not.toContain('安装并继续');
  });

  it('shows the CLI failure beside the retry action in the active form', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom, github], editing: 'wecom', busy: false, error: '断开连接失败',
      loginError: '未找到企业微信连接组件',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toMatch(/<form[^>]*>[\s\S]*role="alert">未找到企业微信连接组件<\/p>[\s\S]*>扫码登录<\/button>/);
    expect(html).toMatch(/<\/form>[\s\S]*role="alert">断开连接失败<\/p>/);
  });

  it('does not expose terminal verification for generation-managed connections', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [{ ...wecom, login: { stateDir: '/data/wecom/generations/test' } }],
      editing: 'wecom', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).not.toContain('已在终端登录，验证');
    expect(html).not.toContain('type="submit"');
  });

  it('keeps a token connector’s button as 验证并连接', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [github], editing: 'github', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: IDLE, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toContain('验证并连接');
    expect(html).not.toContain('扫码登录');
  });

  it('while the login is being checked explicit cancellation remains available', () => {
    const verifying: LoginView = { state: 'verifying', qr: false, qrVersion: 1 };
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: verifying, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).not.toMatch(/<button[^>]*aria-disabled="true"[^>]*>取消<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>取消<\/button>/);
  });

  it('while waiting for the scan shows the QR with alt text, a status line and one 取消 that ends the login', () => {
    const waiting: LoginView = { state: 'waiting_for_scan', qr: true, qrVersion: 2, expiresAt: '2026-10-22T16:05:00.000Z' };
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: waiting, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toContain('src="/api/connectors/wecom/login/qr?v=2"');
    expect(html).toMatch(/alt="企业微信登录二维码[^"]+"/);
    expect(html).toContain('role="status"');
    expect(html).toContain('请用手机上的企业微信扫码');
    expect(html).toContain('00:05 前有效');
    expect(html.match(/>取消</g)).toHaveLength(1);
    for (const word of ['验证并连接', '>扫码登录<']) expect(html).not.toContain(word);
  });

  it('says why a login ended and offers it again', () => {
    const failed: LoginView = { state: 'failed', message: '等待扫码超过 5 分钟，已停止，请重新开始', qr: false, qrVersion: 1 };
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [wecom], editing: 'wecom', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop, login: failed, onLogin: noop, onCancelLogin: noop,
    }));
    expect(html).toContain('等待扫码超过 5 分钟');
    expect(html).toContain('扫码登录');
    expect(html).not.toContain('<img');
  });

  it('is reachable as its own settings section', () => {
    expect(settingsSectionFromHash('#settings/connections')).toBe('connections');
  });
});

describe('bot connector grants', () => {
  it('offers reconnect for an expired list, link or save, and keeps ordinary retries explicit', () => {
    const called: string[] = [];
    const reload = () => { called.push('reload'); };
    const reconnect = () => { called.push('reconnect'); };
    expect(grantRecovery([], reload, reconnect)).toBeUndefined();
    for (const status of [400, 403, 409, 502]) {
      const option = grantRecovery([new ApiError('出错了', status)], reload, reconnect);
      expect(option).toMatchObject({ label: '刷新授权', run: reload, expired: false });
    }
    const expired = new ApiError('已失效', 401);
    for (const position of [0, 1, 2]) {
      const errors = [undefined, new Error('网络出错'), undefined];
      errors[position] = expired;
      expect(grantRecovery(errors, reload, reconnect)).toMatchObject({ label: '重新连接', run: reconnect, expired: true });
    }
    expect(grantRecovery([expired], reload)).toMatchObject({ label: '刷新授权', run: reload, expired: true });
    expect(called).toEqual([]);
  });

  it('describes what the assistant may use', () => {
    const repos = ['acme/widgets', 'acme/gears'];
    expect(grantLine(github, { resources: [], titles: {}, writable: [] })).toBe('未连接');
    expect(grantLine(connected, { resources: [], titles: {}, writable: [] })).toBe('未授权任何仓库');
    expect(grantLine(connected, { resources: repos, titles: {}, writable: repos })).toBe('可读写 2 个仓库：acme/widgets、acme/gears');
    expect(grantLine(connected, { resources: ['INBOX'], titles: {}, writable: [] })).toBe('可读取 1 个仓库：INBOX');
  });

  it('names granted items by their saved titles, falling back to the id for grants saved without one', () => {
    const feishu: ConnectorCatalogEntry = { ...connected, resourceLabel: '群或文档' };
    const grant = { resources: ['chat:oc_1', 'chat:oc_2'], titles: { 'chat:oc_1': '群 · 周会群' }, writable: ['chat:oc_1', 'chat:oc_2'] };
    expect(grantLine(feishu, grant)).toBe('可读写 2 个群或文档：群 · 周会群、chat:oc_2');
  });

  it('says per item what it allows when a connector can write to some kinds only', () => {
    const feishu: ConnectorCatalogEntry = { ...connected, resourceLabel: '群或文档' };
    const titles = { 'chat:oc_1': '群 · 周会群', 'page:a': '文档 · 周报' };
    const grant = { resources: ['chat:oc_1', 'page:a'], titles, writable: ['chat:oc_1'] };
    expect(grantLine(feishu, grant)).toBe('可读写 1 个：群 · 周会群；可读取 1 个：文档 · 周报');
    expect(grantLine(feishu, { ...grant, resources: ['page:a'] })).toBe('可读取 1 个群或文档：文档 · 周报');
  });

  it('never takes a title off the prototype for an id named like an object property', () => {
    expect(grantTitle({}, 'constructor')).toBe('constructor');
    expect(grantTitle({}, 'toString')).toBe('toString');
    expect(grantLine(connected, { resources: ['constructor'], titles: {}, writable: [] })).toBe('可读取 1 个仓库：constructor');
  });

  it('shows an unlisted granted item by its saved title when the picker opens', () => {
    const html = renderToStaticMarkup(createElement(ResourcePicker, {
      botId: 'b1', entry: { ...connected, pastable: true }, granted: ['page:a'], grantedTitles: { 'page:a': '文档 · 周报' },
      onSaved: noop, onCancel: noop,
    }));
    expect(html).toMatch(/<input type="checkbox" checked=""\/><span>文档 · 周报<\/span>/u);
    expect(html).not.toContain('<span>page:a</span>');
  });

  it('says 可读取 for a connector without write tools', () => {
    const readOnly: ConnectorCatalogEntry = { ...connected, resourceLabel: '群', writable: false };
    expect(grantLine(readOnly, { resources: ['项目讨论群'], titles: {}, writable: [] })).toBe('可读取 1 个群：项目讨论群');
  });

  it('words an empty list without tokens, and points to pasting when the connector can check pasted input', () => {
    expect(emptyListNote(connected)).toBe('列表里没有可选的仓库');
    expect(emptyListNote({ ...connected, pastable: true, resourceLabel: '群' })).toBe('列表里没有可选的群，可以在下面填写后加入');
    for (const entry of [connected, { ...connected, pastable: true }]) expect(emptyListNote(entry)).not.toContain('令牌');
  });

  it('keeps an already granted item the list does not show, so it can be unticked', () => {
    const dayuan: ConnectorCatalogEntry = { ...connected, resourceLabel: '群', pastable: true };
    const html = renderToStaticMarkup(createElement(ResourcePicker, {
      botId: 'b1', entry: dayuan, granted: ['项目讨论群'], grantedTitles: {}, onSaved: noop, onCancel: noop,
    }));
    expect(html).toMatch(/<input type="checkbox" checked=""\/><span>项目讨论群<\/span>/u);
  });

  it('keeps unlisted granted items first and in place, with a title once a check has found one', () => {
    const listed = [{ id: 'acme/widgets', name: 'acme/widgets', private: true, url: '' }];
    const rows = pickerRows(listed, ['page:a', 'page:b'], { 'page:b': '周报' });
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['page:a', 'page:a'],
      ['page:b', '周报'],
      ['acme/widgets', 'acme/widgets'],
    ]);
  });

  it('uses the connector\'s own paste hint, defaulting to a link or id', () => {
    const dayuan: ConnectorCatalogEntry = { ...connected, resourceLabel: '群', pastable: true, pasteHint: '输入群名' };
    const html = renderToStaticMarkup(createElement(ResourcePicker, {
      botId: 'b1', entry: dayuan, granted: [], grantedTitles: {}, onSaved: noop, onCancel: noop,
    }));
    expect(html).toContain('placeholder="输入群名"');
    expect(html).toContain('aria-label="输入群名"');
  });

  it('lets the picker take a pasted link or id, inside the same picker', () => {
    const html = renderToStaticMarkup(createElement(ResourcePicker, {
      botId: 'b1', entry: { ...connected, pastable: true }, granted: [], grantedTitles: {}, onSaved: noop, onCancel: noop,
    }));
    expect(html.match(/class="connector-picker"/gu)).toHaveLength(1);
    expect(html).toContain('aria-label="粘贴仓库的链接或 ID"');
    expect(html).toContain('placeholder="粘贴链接或 ID"');
    expect(html).toContain('>加入列表</button>');
    expect(html).toContain('>保存</button>');
  });

  it('does not offer a paste operation on a list-only app', () => {
    const html = renderToStaticMarkup(createElement(ResourcePicker, {
      botId: 'b1', entry: connected, granted: [], grantedTitles: {}, onSaved: noop, onCancel: noop,
    }));
    expect(html).not.toContain('加入列表');
    expect(html).not.toContain('粘贴');
  });

  it('shows official WeCom conversation grants as send-only, separate from document access', () => {
    const entry = { ...wecom, install: connected.install };
    const grant = { resources: ['chat:c', 'page:d'], titles: { 'chat:c': '项目群', 'page:d': '纪要' }, writable: ['chat:c'] };
    expect(grantLine(entry, grant)).toBe('仅可发送 1 个：项目群；可读取 1 个：纪要');
  });
});

describe('connector write card', () => {
  const card: ActionProposal = {
    proposalId: 'p1', runId: 't1', taskId: 't1', botId: 'b1', tool: 'connector_write',
    args: { connectorId: 'github', tool: 'github_comment_issue', repo: 'acme/widgets',
      args: {}, preview: { target: 'acme/widgets #12', title: '评论 #12', body: '已在 1.4.2 修复，请验证' } },
    instruction: '在 acme/widgets #12 下评论', summary: 'GitHub · acme/widgets #12：评论 #12',
    status: 'pending', createdAt: '2026-10-20T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z',
  };
  const render = (proposal: ActionProposal) =>
    renderToStaticMarkup(createElement(ProposalCard, { proposal, onConfirm: async () => {}, onDismiss: async () => {} }));

  it('shows exactly what will be sent before it is confirmed', () => {
    const html = render(card);
    expect(html).toContain('发送到外部应用');
    expect(html).toContain('已在 1.4.2 修复，请验证');
    expect(html).toContain('确认发送');
  });

  it('shows everything else the write sends, such as labels', () => {
    const preview = { target: 'acme/widgets', title: '新 issue', body: '正文', details: ['标签：bug、ui'] };
    const labelled = { ...card, args: { ...card.args, preview } };
    expect(render(labelled)).toContain('标签：bug、ui');
  });

  it('links the receipt once sent, and offers a check when the outcome is unknown', () => {
    const sent = render({ ...card, status: 'confirmed', actionId: 'a1',
      result: { summary: '已发送：GitHub · acme/widgets #12：评论 #12', url: 'https://github.com/acme/widgets/issues/12#issuecomment-1' } });
    expect(sent).toContain('href="https://github.com/acme/widgets/issues/12#issuecomment-1"');
    expect(sent).not.toContain('核对结果');
    const unknown = render({ ...card, status: 'confirmed', actionId: 'a1', result: { summary: '结果不确定：可能已经发送，正在核对' } });
    expect(unknown).toContain('核对结果');
    expect(unknown).toContain('结果待核对');
    expect(unknown).not.toContain('已确认');
    const failed = render({ ...card, status: 'failed', error: '令牌没有这项权限，或仓库不允许访问' });
    expect(failed).toContain('令牌没有这项权限');
  });

  it('offers 编辑 only on a card whose connector lets the body be edited; older cards stay as they were', () => {
    const editable = render({ ...card, args: { ...card.args, edit: { minLength: 1, maxLength: 20000 } } });
    expect(editable).toMatch(/确认发送<\/button><button[^>]*>编辑<\/button><button[^>]*>取消<\/button>/u);
    expect(render(card)).not.toContain('>编辑<');
  });

  it('after an edited send says so and marks the changed lines against the draft', () => {
    const html = render({
      ...card, status: 'confirmed', actionId: 'a1',
      edit: { draftText: '已在 1.4.2 修复\n请验证', finalText: '已在 1.4.3 修复\n请验证' },
      result: { summary: '已按你的修改发送：GitHub · acme/widgets #12：评论 #12', url: 'https://github.com/acme/widgets/issues/12' },
    });
    expect(html).toContain('已按你的修改发送');
    expect(html).toContain('与助手的草稿相比');
    expect(html).toMatch(/proposal-diff-line removed"><span class="visually-hidden">删除：<\/span>已在 1\.4\.2 修复/u);
    expect(html).toMatch(/proposal-diff-line added"><span class="visually-hidden">新增：<\/span>已在 1\.4\.3 修复/u);
    expect(html).toContain('<div class="proposal-diff-line same">请验证</div>');
  });
});
