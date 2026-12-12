import { describe, it, expect } from 'vitest';
import type { ConnectorCatalogEntry } from '../src/connectors/framework/service';
import type { ConnectorCatalog } from '../web/src/connector-catalog';
import { appChoices, appMention, clearMention, filterChoices, grantedChoices } from '../web/src/app-source-picker';
import { connectRequest } from '../web/src/app-intent';

const app = (id: string, name: string): ConnectorCatalogEntry => ({
  id, name, resourceLabel: '资料', description: '合成', pastable: false, writable: true, fields: [], tokenUrl: '', scopesHint: '',
  install: { account: { login: 'local' }, status: 'connected', revision: 7, installedAt: '2026-12-01T00:00:00Z' },
});

function catalog(): ConnectorCatalog {
  return {
    connectors: [app('gitee', 'Gitee'), app('wecom', '企业微信'), { ...app('feishu', '飞书'), install: undefined }],
    grants: {
      wecom: {
        resources: ['page:weekly_A', 'page:weekly_B', 'chat:project'], writable: ['chat:project'],
        titles: { 'page:weekly_A': '文档 · 周报', 'page:weekly_B': '文档 · 周报', 'chat:project': '项目组' },
      },
      gitee: { resources: ['demo/first', 'demo/report'], titles: {}, writable: ['demo/first'] },
    },
  };
}

describe('in-chat app references', () => {
  it('recognizes a single, complete connection request locally and keeps ordinary work as chat', () => {
    for (const [text, id, name, domain] of [
      ['帮我连接企业微信', 'wecom', '企业微信'], ['添加企微插件', 'wecom', '企业微信'],
      ['请问怎么连接飞书？', 'feishu', '飞书', 'feishu.cn'], ['如何接入飞书国际版', 'feishu', 'Lark', 'larksuite.com'],
      ['连接 Ｌａｒｋ。', 'feishu', 'Lark', 'larksuite.com'], ['飞书怎么连接？', 'feishu', '飞书', 'feishu.cn'],
      ['接入码云', 'gitee', 'Gitee'], ['add the Gitee app', 'gitee', 'Gitee'], ['connect WeCom', 'wecom', '企业微信'],
      ['绑定我的邮箱', 'imap', '邮箱'], ['添加 GitHub', 'github', 'GitHub'], ['请帮我连接一下 Notion', 'notion', 'Notion'],
    ] as const) {
      expect(connectRequest(text), text).toEqual({ id, name, domain });
    }
    for (const text of [
      '企业微信', '不要连接 Lark', '连接企业微信和飞书', '帮我连接飞书，读取群消息', '更新 Gitee 连接说明',
      '解绑飞书', '连接飞书 test-key', '“连接企业微信”', '连接企微群', '连接微信', '连接 Gitee\n明天',
      '登录 https://gitee.com', '怎么连接', '@飞书', '连接未知应用', 'add the Linear app', '连接 constructor',
    ]) expect(connectRequest(text), text).toBeUndefined();
  });

  it('targets the requested Feishu service without offering a grant on the other service', () => {
    const data = catalog();
    expect(filterChoices(appChoices(data), 'Lark')).toMatchObject([{ app: 'Lark', domain: 'larksuite.com' }]);
    data.connectors[2] = app('feishu', '飞书');
    data.grants.feishu = { resources: ['chat:one', 'page:two'], writable: [], titles: {} };
    const local = appChoices(data);
    expect(filterChoices(local, '飞书').map(item => item.source?.resource)).toEqual(data.grants.feishu.resources);
    const other = filterChoices(local, 'Ｌａｒｋ');
    expect(other).toMatchObject([{ app: 'Lark', action: '核对账号', domain: 'larksuite.com' }]);
    expect(other[0].source).toBeUndefined();
    expect(grantedChoices(local, 'Lark')).toEqual([]);
    expect(grantedChoices(local, '飞书').map(item => item.source.resource)).toEqual(data.grants.feishu.resources);
    expect(filterChoices(local, 'lark chat')).toEqual([]);
    expect(filterChoices(local, 'chat:one')[0].source?.resource).toBe('chat:one');
  });

  it('keeps email, URL, account names and unrelated text intact', () => {
    for (const text of ['abc@example.org', '甲@乙', 'https://site/@boss', 'a+@b', 'see @name ', 'a@@b', '已完成']) {
      expect(appMention(text, text.length)).toBeUndefined();
    }
    expect(appMention('@', 1)).toMatchObject({ query: '' });
    expect(appMention('资料：＠周报', 6)).toMatchObject({ query: '周报' });
    expect(appMention('读 @gitee', 5)).toBeUndefined();
  });

  it('consumes just the selected mention, preserving surrounding words and the edit point', () => {
    for (const [value, caret, text, at] of [
      ['@gitee', 6, '', 0], ['读 @demo/first 明细', 13, '读 明细', 2], ['请查：＠企微', 6, '请查：', 3],
      ['@飞书 这段话', 3, '这段话', 0], ['  任务\n@周报', 8, '  任务\n', 5],
    ] as const) {
      const token = appMention(value, caret);
      expect(token, value).toBeDefined();
      expect(clearMention(value, token!), value).toEqual({ text, at });
    }
  });

  it('lists only readable grants, prioritizes local services and distinguishes same-name documents', () => {
    const choices = appChoices(catalog());
    const granted = choices.filter(item => item.source);
    expect(granted.map(item => item.source?.resource)).toEqual(['page:weekly_A', 'page:weekly_B', 'demo/first', 'demo/report']);
    expect(granted[0].title).not.toBe(granted[1].title);
    expect(granted.every(item => item.source?.revision === 7)).toBe(true);
    expect(filterChoices(choices, '企微 周报')).toHaveLength(2);
    expect(filterChoices(choices, 'ＧＩＴＥＥ repoRT').map(item => item.title)).toEqual(['demo/report']);
    expect(filterChoices(choices, '码云').filter(item => item.source)).toHaveLength(2);
    expect(filterChoices(choices, '飞书').map(item => item.action)).toEqual(['连接']);
    expect(filterChoices(choices, 'unknown')).toHaveLength(0);
  });

  it('offers setup instead of a half-connected, sending-only or inaccessible source', () => {
    const data = catalog();
    data.grants.wecom.resources = ['chat:project'];
    data.connectors[0].install!.disconnectPending = true;
    expect(appChoices(data).some(item => item.source)).toBe(false);
    delete data.connectors[0].install!.disconnectPending;
    data.connectors[0].install!.revision = undefined;
    expect(appChoices(data).some(item => item.source)).toBe(false);
  });
});
