import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LoginView } from '../src/connectors/framework/login';
import type { ConnectorCatalogEntry } from '../src/connectors/framework/service';
import { CONNECTOR_PLUGINS } from '../src/connectors/plugins/index';
import { TokenForm } from '../web/src/ConnectorSetup';

const noop = () => {};
const idle: LoginView = { state: 'idle', qr: false, qrVersion: 0 };

function form(id: string, domain?: string, login = idle) {
  const { manifest, writeTools, checkResource } = CONNECTOR_PLUGINS.find(plugin => plugin.manifest.id === id)!;
  const { name, description, auth, resource } = manifest;
  const entry: ConnectorCatalogEntry = {
    id, name, description, resourceLabel: resource.label, writable: writeTools.length > 0, pastable: !!checkResource,
    fields: auth.fields.map(field => domain && field.key === 'domain' ? { ...field, defaultValue: domain } : field),
    tokenUrl: auth.tokenUrl, scopesHint: auth.scopesHint,
    ...(id === 'wecom' && { login: {} }),
  };
  return renderToStaticMarkup(createElement(TokenForm, {
    entry, busy: false, loginError: '', login, onCancel: noop, onSubmit: noop, onLogin: noop, onCancelLogin: noop,
  }));
}

describe('first connection help', () => {
  it('clarifies recent files, chat and permissions before starting the official WeCom scan', () => {
    const html = form('wecom');
    expect(html.slice(0, html.indexOf('<details'))).toContain('不读取聊天记录');
    expect(html).toContain('需安装官方组件');
    expect(html).toContain('最近打开');
    expect(html).toContain('同一账号');
    expect(html).toContain('整个工作簿');
    expect(html).toContain('工作台 → 智能机器人');
    expect(html).toContain('每次发送');
    expect(html).toContain('https://github.com/WecomTeam/wecom-cli');
    expect(html.indexOf('最近打开')).toBeLessThan(html.indexOf('高级设置与诊断'));
    expect(form('wecom', undefined, { state: 'waiting_for_scan', qr: true, qrVersion: 1 })).not.toContain('<details');
  });

  it('distinguishes Gitee personal tokens and makes the repository grant explicit even for Issue links', () => {
    const html = form('gitee');
    expect(html.slice(0, html.indexOf('<input'))).toContain('MCP 企业令牌');
    expect(html).toContain('href="https://gitee.com/profile/personal_access_tokens"');
    expect(html).toContain('placeholder="粘贴 Gitee 私人令牌"');
    expect(html).toContain('生成新令牌');
    expect(html).toContain('包含写入');
    expect(html).toContain('整个仓库');
    expect(html).toContain('Issue 或 PR 链接');
  });

  it.each([
    ['feishu.cn', '凭证与基础信息', '添加文档应用', 'larksuite.com'],
    ['larksuite.com', 'Credentials &amp; Basic Info', 'Add Application', 'feishu.cn'],
  ])('pairs the %s console with the document and group prerequisites', (domain, credentials, addApp, other) => {
    const html = form('feishu', domain);
    expect(html).toContain(`href="https://open.${domain}/app"`);
    expect(html).not.toContain(`https://open.${other}/app`);
    expect(html).toContain(credentials);
    expect(html).toContain(addApp);
    if (domain === 'larksuite.com') expect(html).not.toContain('凭证与基础信息');
    expect(html).toContain('自建应用');
    expect(html).toContain('发布');
    expect(html).toContain('机器人加入');
    expect(html).toContain('同一服务域');
    expect(html).toContain('新版文档');
    expect(html).toContain('阅读权限');
    expect(html).toContain('知识库');
    expect(html).toContain(domain === 'feishu.cn' ? 'wiki:node:read' : 'wiki:wiki:readonly');
    expect(html).not.toContain(domain === 'feishu.cn' ? 'wiki:wiki:readonly' : 'wiki:node:read');
  });

  it.each(['gitee', 'feishu'])('keeps the %s scope list in sync with the plugin and folded by default', id => {
    const { auth } = CONNECTOR_PLUGINS.find(plugin => plugin.manifest.id === id)!.manifest;
    const hint = [form(id), ...(id === 'feishu' ? [form(id, 'larksuite.com')] : [])]
      .map(html => html.match(/<details[^>]*><summary>需要哪些权限？<\/summary>[\s\S]*?<\/details>/u)?.[0]).join('');
    expect(hint).not.toContain(' open=');
    expect(hint).toContain('按需');
    expect(hint).toContain('确认');
    const scopes = new Set(auth.scopesHint.match(/\b[a-z][a-z_.:]+\b/gu));
    expect(new Set(Array.from(hint.matchAll(/<code>([^<]+)<\/code>/gu), match => match[1]))).toEqual(scopes);
  });

  it('leaves other plugins, including WeCom via Dayuan, with their own instructions', () => {
    for (const id of ['github', 'wecom-dayuan', 'notion', 'imap']) {
      const { auth } = CONNECTOR_PLUGINS.find(plugin => plugin.manifest.id === id)!.manifest;
      const html = form(id);
      expect(html).toContain(`href="${auth.tokenUrl}"`);
      expect(html).toContain(auth.scopesHint);
      expect(html).not.toContain('不读取聊天记录');
    }
  });
});
