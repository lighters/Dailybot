import { useCallback, useEffect, useState } from 'react';
import type { ConnectorResource } from '../../src/connectors/framework/contract';
import type { ConnectorCatalogEntry } from '../../src/connectors/framework/service';
import { api } from './api';
import { settingsHash } from './SettingsDialog';

export function grantLine(entry: ConnectorCatalogEntry, granted: string[]): string {
  if (!entry.install) return '未连接';
  if (entry.install.status === 'needs_reauth') return '令牌已失效，请在设置 → 连接里重新填写';
  return granted.length ? `可读写 ${granted.length} 个${entry.resourceLabel}：${granted.join('、')}` : `未授权任何${entry.resourceLabel}`;
}

function ResourcePicker({ botId, entry, granted, onSaved, onCancel }: {
  botId: string;
  entry: ConnectorCatalogEntry;
  granted: string[];
  onSaved: (resources: string[]) => void;
  onCancel: () => void;
}) {
  const [items, setItems] = useState<ConnectorResource[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [chosen, setChosen] = useState(new Set(granted));
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (next: number) => {
    setBusy(true);
    try {
      const result = await api<{ items: ConnectorResource[]; hasMore: boolean }>(`/api/connectors/${entry.id}/resources?page=${next}`);
      setItems(current => (next === 1 ? result.items : [...current, ...result.items]));
      setHasMore(result.hasMore);
      setPage(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [entry.id]);
  useEffect(() => {
    void load(1);
  }, [load]);

  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next);
  };
  // Saving waits for the host: it checks every repository against the token before granting it.
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await api<{ resources: string[] }>(`/api/bots/${botId}/connectors/${entry.id}`, { resources: [...chosen] }, 'PUT');
      onSaved(saved.resources);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="connector-picker">
      <div className="connector-picker-list">
        {items.map(item => (
          <label key={item.id}>
            <input type="checkbox" checked={chosen.has(item.id)} onChange={() => toggle(item.id)} />
            <span>{item.name}</span>
            {item.private && <small>私有</small>}
          </label>
        ))}
        {!busy && items.length === 0 && !error && <small>令牌能访问的{entry.resourceLabel}为空</small>}
        {hasMore && (
          <button type="button" className="settings-button" disabled={busy} onClick={() => void load(page + 1)}>加载更多</button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="connector-form-actions">
        <button type="button" className="settings-button" onClick={onCancel}>取消</button>
        <button type="button" className="settings-button primary" disabled={busy} onClick={() => void save()}>保存</button>
      </div>
    </div>
  );
}

/** Bot details → 工作应用: which repositories this assistant may read and propose writes to. */
export function BotConnectors({ botId, disabled }: { botId: string; disabled: boolean }) {
  const [connectors, setConnectors] = useState<ConnectorCatalogEntry[]>([]);
  const [grants, setGrants] = useState<Record<string, string[]>>({});
  const [picking, setPicking] = useState<string>();
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const catalog = (await api<{ connectors: ConnectorCatalogEntry[] }>('/api/connectors')).connectors;
      const pairs = await Promise.all(catalog.filter(c => c.install).map(async c =>
        [c.id, (await api<{ resources: string[] }>(`/api/bots/${botId}/connectors/${c.id}`)).resources] as const));
      setConnectors(catalog);
      setGrants(Object.fromEntries(pairs));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [botId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section className="panel-group">
      <h3>工作应用</h3>
      <div className="panel-card">
        {connectors.map(entry => {
          const granted = grants[entry.id] ?? [];
          const usable = entry.install?.status === 'connected';
          return (
            <div className="panel-row connector-row" key={entry.id}>
              <span className="panel-row-main">
                <span className="panel-row-title">{entry.name}</span>
                <small>{grantLine(entry, granted)}</small>
              </span>
              {usable && picking !== entry.id && (
                <button className="settings-button" disabled={disabled} onClick={() => setPicking(entry.id)}>
                  选择{entry.resourceLabel}
                </button>
              )}
              {!usable && <a className="settings-button" href={settingsHash('connections')}>去连接</a>}
              {picking === entry.id && (
                <ResourcePicker
                  botId={botId}
                  entry={entry}
                  granted={granted}
                  onCancel={() => setPicking(undefined)}
                  onSaved={resources => {
                    setGrants({ ...grants, [entry.id]: resources });
                    setPicking(undefined);
                  }}
                />
              )}
            </div>
          );
        })}
        <p className="panel-card-note">新建 issue 或评论时会先生成确认卡，你确认后才发送。</p>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </section>
  );
}
