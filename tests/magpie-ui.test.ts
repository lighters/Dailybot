import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MagpieConnection } from '../web/src/MagpieConnection';
import { ConnectionRow, type ConnectionInfo } from '../web/src/ModelPanel';

const connection: ConnectionInfo = {
  providerId: 'magpie', name: 'Magpie', authTypes: [], status: 'disconnected',
};
const noop = () => {};
const render = (overrides: Partial<Parameters<typeof MagpieConnection>[0]> = {}) =>
  renderToStaticMarkup(createElement(MagpieConnection, { connection, busy: false, ...overrides }));
const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gu)].map(match => match[1]);

describe('Magpie settings connection', () => {
  it('renders the local default and an optional empty password with one explicit check action', () => {
    const html = render();
    expect(html).toContain('class="connection-row"');
    expect(html).toContain('http://127.0.0.1:3425/v1');
    expect(html).toContain('网关密钥（可选）');
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('magpie-dailybot');
    expect(buttons(html)).toEqual(['检查并连接', '取消']);
    expect(html).toContain('只检查服务与模型目录，不测试模型回复');
    expect(html).toContain('对话和资料会交给 Magpie，再转发至其中配置的模型服务');
    expect(html).toContain('不会读取 Magpie 或其他应用的凭据');
    expect(html).not.toContain('保存 API key');
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('role="tab');
  });

  it('renders saved address and model count with refresh and disconnect only', () => {
    const html = render({
      connection: { ...connection, status: 'connected' },
      magpie: { baseUrl: 'http://localhost:3425/v1', modelCount: 7 },
    });
    expect(html).toContain('已连接');
    expect(html).toContain('目录中有 7 个模型');
    expect(html).toContain('http://localhost:3425/v1');
    expect(buttons(html)).toEqual(['刷新模型', '断开']);
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('费用');
  });

  it('shows catalog errors in the row and keeps all network actions mutually disabled while busy', () => {
    const html = render({
      busy: true,
      magpie: { baseUrl: 'http://127.0.0.1:3425/v1', modelCount: 0, catalogError: '模型目录暂时不可用，请重试' },
    });
    expect(html).toContain('role="alert">模型目录暂时不可用，请重试');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>检查并连接/u);
    const connected = render({ connection: { ...connection, status: 'connected' }, busy: true });
    expect(connected.match(/<button[^>]*disabled=""/gu)).toHaveLength(2);
    expect(connected).not.toContain('目录中有 0 个模型');
  });

  it('keeps empty-auth Magpie out of generic key and OAuth connection paths', () => {
    const html = renderToStaticMarkup(createElement(ConnectionRow, {
      connection, busy: false, login: { status: 'idle' }, onLogin: noop,
      onApiKey: async () => true, onDisconnect: noop, onCallback: async () => true, onCancel: noop,
    }));
    expect(buttons(html)).toEqual([]);
    expect(html).not.toContain('<input');
  });
});
