import { useEffect, useState, type ReactNode } from 'react';
import type { AppSource } from '../../src/contracts/app-source';
import type { WorkLink } from '../../src/contracts/work-link';
import { appName, connectorUsable, grantTitle, loadCatalog, type ConnectorCatalog } from './connector-catalog';
import { useMarketRevision } from './market-changes';
import { linkScope, linkService, linkSource, matchesService } from './work-link-draft';

type Props = {
  botId: string;
  link: WorkLink;
  disabled: boolean;
  onChoose: (source: AppSource) => void;
  onMarket: () => void;
  children?: ReactNode;
};

/** The catalog is local. Nothing from the draft goes to the host until the user checks a link or sends a message. */
export function WorkLinkHint({ botId, link, disabled, onChoose, onMarket, children }: Props) {
  const version = useMarketRevision('source');
  const [read, setRead] = useState<{ version: number; catalog?: ConnectorCatalog }>();
  useEffect(() => {
    let live = true;
    void loadCatalog(botId).then(
      catalog => { if (live) setRead({ version, catalog }); },
      () => { if (live) setRead({ version }); },
    );
    return () => { live = false; };
  }, [botId, version]);
  const loading = read?.version !== version;
  const catalog = !loading ? read?.catalog : undefined;
  const { connectorId, resource } = link;
  const entry = catalog?.connectors.find(item => item.id === connectorId);
  const grant = catalog?.grants[connectorId];
  const source = linkSource(link, entry, grant);
  const name = linkService(link);
  const mismatch = entry?.install && !matchesService(link, entry);
  const title = source && grant ? grantTitle(grant.titles, resource) : '';
  const active = entry && connectorUsable(entry);
  const target = connectorId === 'gitee' ? linkScope(link) : title || linkScope(link);
  const action = source ? '只读引用' : !entry || mismatch ? '查看连接' : active ? '选择资料' : '连接应用';
  return (
    <div className="work-link-hint" role="group" aria-label="草稿中的工作链接">
      <span className="app-mark" data-app={connectorId} aria-hidden="true"/>
      <span role="status" title={target}>
        {mismatch ? <>这是 {name} 链接，当前连接了{appName(entry)}</>
          : <>{name} · <bdi>{target}</bdi></>}
      </span>
      <button type="button" disabled={disabled || loading} onClick={() => source ? onChoose(source) : onMarket()}>
        {loading ? '核对中…' : action}
      </button>
      {children}
    </div>
  );
}
