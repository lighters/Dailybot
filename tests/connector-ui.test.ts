import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ActionProposal } from '../src/contracts/domain';
import type { ConnectorCatalogEntry } from '../src/connectors/framework/service';
import { emptyListNote, grantLine, pickerRows, ResourcePicker } from '../web/src/BotConnectors';
import { ConnectorSettingsView, connectorStatus } from '../web/src/ConnectorSettings';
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

describe('connector settings', () => {
  it('says whether each connector is connected, and to whom', () => {
    expect(connectorStatus(github)).toEqual({ text: '未连接', warn: false });
    expect(connectorStatus(connected)).toEqual({ text: '已连接 · octo', warn: false });
    expect(connectorStatus({ ...connected, install: { ...connected.install!, status: 'needs_reauth' } }).warn).toBe(true);
  });

  it('asks for the token in a masked field with where to create it', () => {
    const html = renderToStaticMarkup(createElement(ConnectorSettingsView, {
      connectors: [github], editing: 'github', busy: false, error: '',
      onEdit: noop, onInstall: noop, onUninstall: noop,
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
      onEdit: noop, onInstall: noop, onUninstall: noop,
    }));
    for (const word of ['能读写哪些仓库', 'issue', '更换令牌']) expect(html).not.toContain(word);
    expect(html).toContain('重新填写');
    expect(connectorStatus({ ...connected, install: { ...connected.install!, status: 'needs_reauth' } }).text).not.toContain('令牌');
  });

  it('is reachable as its own settings section', () => {
    expect(settingsSectionFromHash('#settings/connections')).toBe('connections');
  });
});

describe('bot connector grants', () => {
  it('describes what the assistant may use', () => {
    expect(grantLine(github, [])).toBe('未连接');
    expect(grantLine(connected, [])).toBe('未授权任何仓库');
    expect(grantLine(connected, ['acme/widgets', 'acme/gears'])).toBe('可读写 2 个仓库：acme/widgets、acme/gears');
    expect(grantLine({ ...connected, writable: false }, ['INBOX'])).toBe('可读取 1 个仓库：INBOX');
  });

  it('says 可读取 for a connector without write tools', () => {
    const readOnly: ConnectorCatalogEntry = { ...connected, resourceLabel: '群', writable: false };
    expect(grantLine(readOnly, ['项目讨论群'])).toBe('可读取 1 个群：项目讨论群');
  });

  it('words an empty list without tokens, and points to pasting when the connector can check pasted input', () => {
    expect(emptyListNote(connected)).toBe('列表里没有可选的仓库');
    expect(emptyListNote({ ...connected, pastable: true, resourceLabel: '群' })).toBe('列表里没有可选的群，可以在下面填写后加入');
    for (const entry of [connected, { ...connected, pastable: true }]) expect(emptyListNote(entry)).not.toContain('令牌');
  });

  it('keeps an already granted item the list does not show, so it can be unticked', () => {
    const dayuan: ConnectorCatalogEntry = { ...connected, resourceLabel: '群', pastable: true };
    const html = renderToStaticMarkup(createElement(ResourcePicker, {
      botId: 'b1', entry: dayuan, granted: ['项目讨论群'], onSaved: noop, onCancel: noop,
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
      botId: 'b1', entry: dayuan, granted: [], onSaved: noop, onCancel: noop,
    }));
    expect(html).toContain('placeholder="输入群名"');
    expect(html).toContain('aria-label="输入群名"');
  });

  it('lets the picker take a pasted link or id, inside the same picker', () => {
    const html = renderToStaticMarkup(createElement(ResourcePicker, {
      botId: 'b1', entry: connected, granted: [], onSaved: noop, onCancel: noop,
    }));
    expect(html.match(/class="connector-picker"/gu)).toHaveLength(1);
    expect(html).toContain('aria-label="粘贴仓库的链接或 ID"');
    expect(html).toContain('placeholder="粘贴链接或 ID"');
    expect(html).toContain('>加入列表</button>');
    expect(html).toContain('>保存</button>');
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
});
