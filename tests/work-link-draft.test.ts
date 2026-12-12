import { expect, it } from 'vitest';
import type { ConnectorCatalogEntry, GrantedResources } from '../src/connectors/framework/service';
import { workLink } from '../src/contracts/work-link';
import { checkedLinkMatches, linkScope, linkService, linkSource, matchesService } from '../web/src/work-link-draft';

const entry: ConnectorCatalogEntry = {
  id: 'gitee', name: 'Gitee', resourceLabel: '仓库', description: '', pastable: true, writable: true,
  fields: [], tokenUrl: '', scopesHint: '',
  install: { account: { login: 'local' }, installedAt: '', revision: 4, status: 'connected' },
};
const grant: GrantedResources = {
  resources: ['demo/app', 'demo/more'], titles: { 'demo/more': 'demo/app' }, writable: [],
};

it('suggests only the exact granted repo and current connection, never a title or a sole other grant', () => {
  const link = workLink('看一下 https://gitee.com/demo/app/issues/I123?ignored=1')!;
  expect(linkService(link)).toBe('Gitee');
  expect(linkSource(link, entry, grant)).toEqual({ connectorId: entry.id, resource: 'demo/app', revision: 4 });
  expect(linkSource(link, entry, { ...grant, resources: ['demo/more'] })).toBeUndefined();
  expect(linkSource(link, { ...entry, id: 'github' }, grant)).toBeUndefined();
  expect(linkSource(link, { ...entry, install: undefined }, grant)).toBeUndefined();
  expect(linkSource(link, { ...entry, install: { ...entry.install!, status: 'needs_reauth' } }, grant)).toBeUndefined();
  expect(linkSource(link, { ...entry, install: { ...entry.install!, revision: undefined } }, grant)).toBeUndefined();
  expect(linkSource(link, { ...entry, install: { ...entry.install!, disconnectPending: true } }, grant)).toBeUndefined();
});

it('resolves a wiki node to its exact checked page and never grants a wiki alias', () => {
  const token = 'W'.repeat(27);
  const id = 'page:' + 'D'.repeat(27);
  const url = `https://team.feishu.cn/wiki/${token}`;
  const link = workLink(url + '?from=share')!;
  const current = { ...entry, id: 'feishu', name: '飞书' };
  const allowed = { ...grant, resources: [id, 'page:' + token] };
  expect(linkScope(link)).toBe('知识库文档');
  expect(linkSource(link, current, allowed)).toBeUndefined();
  expect(linkSource(link, current, { ...allowed, resources: ['wiki:' + token] })).toBeUndefined();
  expect(linkSource(link, current, allowed, { id, url })).toEqual({ connectorId: 'feishu', resource: id, revision: 4 });
  expect(linkSource(link, current, { ...allowed, resources: [] }, { id, url })).toBeUndefined();
  for (const wrong of [
    { id, url: url + '?query' }, { id, url: url.replace('team', 'another') }, { id: 'chat:oc_X', url },
    { id: 'wiki:' + token, url }, { id: 'page:short', url }, { id, url: '' },
  ]) {
    expect(checkedLinkMatches(link, wrong)).toBe(false);
    expect(linkSource(link, current, allowed, wrong)).toBeUndefined();
  }
  const other = workLink(url.replace('feishu.cn', 'larksuite.com'))!;
  expect(linkSource(other, current, allowed, { id, url: other.url })).toBeUndefined();
  const docLink = workLink(url.replace('/wiki/', '/docx/'))!;
  expect(checkedLinkMatches(docLink, { id, url: docLink.url })).toBe(false);
});

it('does not present the same document identifier from another service as authorized', () => {
  const id = 'Q'.repeat(27);
  const target = workLink(`https://tenant.larksuite.com/docx/${id}`)!;
  const feishu = { ...entry, id: 'feishu', name: '飞书' };
  const lark = { ...feishu, fields: [
    { key: 'domain', label: '服务域', defaultValue: 'larksuite.com', required: true, sensitive: false },
  ] };
  const permissions = { resources: ['page:' + id], titles: {}, writable: [] };
  expect(linkService(target)).toBe('Lark');
  expect(matchesService(target, feishu)).toBe(false);
  expect(linkSource(target, feishu, permissions)).toBeUndefined();
  expect(linkSource(target, lark, permissions)).toEqual({ connectorId: 'feishu', resource: 'page:' + id, revision: 4 });
  expect(linkSource({ ...target, domain: 'feishu.cn' }, lark, permissions)).toBeUndefined();
});

it('requires an exact online document kind for WeCom and never suggests sending-only sessions', () => {
  const link = workLink('https://doc.weixin.qq.com/sheet/weekly_A')!;
  const wecom = { ...entry, id: 'wecom' };
  const permissions = { resources: [link.resource], titles: { [link.resource]: '表格 · 计划' }, writable: [] };
  expect(linkSource(link, wecom, permissions)?.resource).toBe(link.resource);
  expect(linkSource({ ...link, kind: 'doc' }, wecom, permissions)).toBeUndefined();
  expect(linkSource(link, wecom, { ...permissions, titles: {} })).toBeUndefined();
  expect(linkSource({ ...link, kind: 'chat', resource: 'chat:q' }, wecom, {
    resources: ['chat:q'], titles: {}, writable: ['chat:q'],
  })).toBeUndefined();
});
