import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { DISCONNECT_PENDING } from '../../src/contracts/domain';
import { appName, connectorUsable, EMPTY_GRANT, grantTitle, loadCatalog, sendOnly } from './connector-catalog';
import { PanelRow } from './PanelRow';
import { marketChanged, useMarketRevision } from './market-changes';
import { ResourcePicker } from './ResourcePicker';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';
import { settingsHash } from './settings-hash';

export { connectorUsable, grantTitle };
export { emptyListNote, pickerRows, ResourcePicker } from './ResourcePicker';

/** One word for what a grant allows, used by 助手详情 → 连接 and 设置 → 权限 alike. */
export function grantVerb(writable: boolean): string {
  return writable ? '可读写' : '可读取';
}

/**
 * Writability is per resource kind (Feishu sends to chats but only reads documents): one verb when every item
 * allows the same, otherwise the items are grouped by verb.
 */
export function grantLine(entry: ConnectorCatalogEntry, { resources, titles, writable }: GrantedResources): string {
  if (!entry.install) return '未连接';
  if (entry.install.disconnectPending) return DISCONNECT_PENDING;
  if (entry.install.status === 'needs_reauth') {
    return entry.login ? '授权已失效，请在设置 → 应用连接里重新连接' : '令牌已失效，请在设置 → 应用连接里重新填写';
  }
  if (!resources.length) return `未授权任何${entry.resourceLabel}`;
  const count = `${resources.length} 个${entry.resourceLabel}`;
  const verb = (id: string) => sendOnly(entry.id, id) ? '仅可发送' : grantVerb(writable.includes(id));
  const groups = new Map<string, string[]>();
  for (const id of resources) {
    const label = verb(id);
    const names = groups.get(label) ?? [];
    names.push(grantTitle(titles, id));
    groups.set(label, names);
  }
  if (groups.size === 1) return `${verb(resources[0])} ${count}：${resources.map(id => grantTitle(titles, id)).join('、')}`;
  return ['仅可发送', '可读写', '可读取'].flatMap(label => {
    const names = groups.get(label);
    return names ? [`${label} ${names.length} 个：${names.join('、')}`] : [];
  }).join('；');
}

/** Bot details → 连接: the resources this assistant may use through each application. */
export function BotConnectors({ botId, disabled }: { botId: string; disabled: boolean }) {
  const [connectors, setConnectors] = useState<ConnectorCatalogEntry[]>([]);
  const [grants, setGrants] = useState<Record<string, GrantedResources>>({});
  const [picking, setPicking] = useState<string>();
  const [error, setError] = useState('');
  const section = useRef<HTMLElement>(null);
  const previousPicker = useRef<string>(undefined);
  useLayoutEffect(() => {
    const previous = previousPicker.current;
    previousPicker.current = picking;
    if (picking) {
      section.current?.querySelector<HTMLElement>('.connector-picker')?.focus();
    } else if (previous && document.activeElement === document.body) {
      section.current?.querySelector<HTMLElement>(`[data-resource-picker="${CSS.escape(previous)}"]`)?.focus();
    }
  }, [picking]);

  const [attempt, setAttempt] = useState(0);
  const revision = useMarketRevision('connectors');
  useEffect(() => {
    let active = true;
    setError('');
    setPicking(undefined);
    setConnectors([]);
    void loadCatalog(botId).then(catalog => {
      if (!active) return;
      setConnectors(catalog.connectors);
      setGrants(catalog.grants);
    }, (e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [botId, attempt, revision]);

  return (
    <section className="panel-group" ref={section}>
      <div className="panel-group-heading">
        <h3>连接</h3>
        {connectors.some(entry => !connectorUsable(entry)) && (
          <a className="settings-button" href={settingsHash('connections')}>应用连接</a>
        )}
      </div>
      <div className="panel-card">
        {connectors.map(entry => {
          const grant = grants[entry.id] ?? EMPTY_GRANT;
          const usable = connectorUsable(entry);
          return (
            <PanelRow key={entry.id} className="connector-row" title={appName(entry)} note={grantLine(entry, grant)}>
              {usable && picking !== entry.id && (
                <SettingsButton disabled={disabled} data-resource-picker={entry.id} onClick={() => setPicking(entry.id)}>
                  选择{entry.resourceLabel}
                </SettingsButton>
              )}
              {picking === entry.id && (
                <ResourcePicker
                  botId={botId}
                  entry={entry}
                  granted={grant.resources}
                  grantedTitles={grant.titles}
                  onReload={() => setAttempt(current => current + 1)}
                  onCancel={() => setPicking(undefined)}
                  onSaved={grant => {
                    setGrants(current => ({ ...current, [entry.id]: grant }));
                    marketChanged('source');
                    setPicking(current => current === entry.id ? undefined : current);
                  }}
                />
              )}
            </PanelRow>
          );
        })}
        <p className="panel-card-note">要发送或新建内容时会先生成确认卡，你确认后才发送。</p>
        {error && (
          <SettingsNotice error>
            {error} <SettingsButton onClick={() => setAttempt(current => current + 1)}>重试</SettingsButton>
          </SettingsNotice>
        )}
      </div>
    </section>
  );
}
