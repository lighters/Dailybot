import { sendOnly, wecomPageKind, type AppSource } from '../../src/contracts/app-source';
import type { WorkLink } from '../../src/contracts/work-link';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { connectorUsable } from './connector-catalog';

export function linkService(link: WorkLink) {
  if (link.connectorId === 'gitee') return 'Gitee';
  if (link.connectorId === 'wecom') return '企业微信';
  return link.domain === 'larksuite.com' ? 'Lark' : '飞书';
}

export function linkScope(link: WorkLink) {
  if (link.connectorId === 'gitee') return `仓库 ${link.resource}`;
  return link.kind === 'chat' ? '群聊' : link.kind === 'sheet' ? '工作簿' : '文档';
}

export function matchesService(link: WorkLink, entry: ConnectorCatalogEntry) {
  if (link.connectorId !== entry.id) return false;
  const domain = entry.fields.find(field => field.key === 'domain')?.defaultValue ?? 'feishu.cn';
  return entry.id !== 'feishu' || link.domain === domain;
}

/** A matching name is insufficient. Titles may repeat across grants, and app ids can repeat across clouds. */
export function linkSource(link: WorkLink, entry?: ConnectorCatalogEntry, grant?: GrantedResources): AppSource | undefined {
  if (!entry || !connectorUsable(entry) || !matchesService(link, entry)) return;
  const { connectorId, resource, kind } = link;
  const revision = entry.install?.revision;
  if (revision === undefined || !grant?.resources.includes(resource) || sendOnly(connectorId, resource)) return;
  if (connectorId === 'wecom' && wecomPageKind(connectorId, resource, grant.titles[resource]) !== kind) return;
  return { connectorId, resource, revision };
}
