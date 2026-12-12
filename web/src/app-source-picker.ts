import { distinctTitles, type AppSource } from '../../src/contracts/app-source';
import { appName, connectorUsable, sendOnly, serviceDomain, type ConnectorCatalog } from './connector-catalog';
import { serviceRequest, type ServiceDomain } from './app-intent';
import { appGuide, domesticFirst, matchesTerms } from './plugin-market';

export type AppMention = { start: number; end: number; query: string };
export type AppChoice = {
  appId: string;
  app: string;
  title: string;
  search: string;
  action: string;
  source?: AppSource;
  domain?: ServiceDomain;
};

// Allow both keyboards. Do not open in an email, repository URL or the middle of an existing token.
export function appMention(text: string, end: number): AppMention | undefined {
  if (end < 1 || end > text.length || /[\p{L}\p{N}_./-]/u.test(text.slice(end, end + 1))) return;
  // Inspect a bounded suffix, including the previous character and at most 80 Unicode code points.
  const hit = /(?:^|[\s：:（(【，、。「])[@＠]([\p{L}\p{N}_./-]{0,80})$/u.exec(text.slice(Math.max(0, end - 162), end));
  if (!hit) return;
  return { start: end - hit[1].length - 1, end, query: hit[1] };
}

export function clearMention(text: string, token: AppMention) {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const rest = !before || before.endsWith(' ') ? after.replace(/^ /, '') : after;
  return { text: before + rest, at: token.start };
}

/** Build once per local snapshot, without browsing accounts or sending keystrokes to any provider. */
export function appChoices(catalog: ConnectorCatalog): AppChoice[] {
  const granted: AppChoice[] = [];
  const setup: AppChoice[] = [];
  for (const entry of domesticFirst(catalog.connectors)) {
    const grant = catalog.grants[entry.id];
    const revision = entry.install?.revision;
    const usable = connectorUsable(entry) && revision !== undefined;
    const app = appName(entry);
    const domain = entry.install && serviceDomain(entry);
    const guide = appGuide(entry);
    const keys = [app, entry.name, entry.id, guide.aliases].join(' ');
    const readable = usable && grant ? grant.resources.filter(id => !sendOnly(entry.id, id)) : [];
    if (grant && readable.length && revision !== undefined) {
      const names = distinctTitles(readable.map(id => ({ id, name: Object.hasOwn(grant.titles, id) ? grant.titles[id] : id })));
      for (const resource of readable) {
        const title = names.get(resource) ?? resource;
        granted.push({
          appId: entry.id, app, domain, title, search: `${keys} ${title} ${resource}`, action: '只读',
          source: { connectorId: entry.id, resource, revision },
        });
      }
    } else {
      const action = usable ? '选择资料' : entry.install ? '检查连接' : '连接';
      setup.push({ appId: entry.id, app, domain, title: guide.summary, search: keys, action });
    }
  }
  return [...granted, ...setup];
}

export function filterChoices(choices: AppChoice[], query: string) {
  const terms = query.trim().split(/\s+/u);
  if (!terms[0]) return choices;
  const target = terms.map(serviceRequest).find(item => item?.domain);
  if (target && terms.length === 1) {
    const current = choices.find(choice => choice.appId === target.id);
    if (!current) return [];
    if (!current.domain) return [{ ...current, app: target.name, domain: target.domain }];
    if (current.domain !== target.domain) return [{
      appId: target.id, app: target.name, domain: target.domain,
      title: `当前连接的是 ${current.app}`, action: '核对账号', search: query,
    }];
    return choices.filter(choice => choice.appId === target.id);
  }
  return choices.filter(choice => (!target || !choice.domain || target.domain === choice.domain) && matchesTerms(choice.search, query));
}

/** A plan may select only granted resources. Setup and account-switch suggestions belong to chat. */
export function grantedChoices(choices: AppChoice[], query: string) {
  return filterChoices(choices, query).filter((item): item is AppChoice & { source: AppSource } => !!item.source);
}
