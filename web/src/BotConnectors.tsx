import { useCallback, useEffect, useId, useState } from 'react';
import { RESOURCE_INPUT_CHARACTERS, type ConnectorResource } from '../../src/connectors/framework/contract';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { DISCONNECT_PENDING } from '../../src/contracts/domain';
import { api } from './api';
import { settingsHash } from './settings-hash';

/** One word for what a grant allows, used by 助手详情 → 连接 and 设置 → 权限 alike. */
export function grantVerb(writable: boolean): string {
  return writable ? '可读写' : '可读取';
}

/**
 * A granted id's saved title; grants saved before titles were kept show the id itself. Ids can be free text (a
 * group name such as "constructor"), so only the map's own entries count.
 */
export function grantTitle(titles: Readonly<Record<string, string>>, id: string): string {
  return Object.hasOwn(titles, id) ? titles[id] : id;
}

/** Connected and not being disconnected: only then can resources be picked; otherwise the row links to 连接. */
export function connectorUsable(entry: ConnectorCatalogEntry): boolean {
  return entry.install?.status === 'connected' && !entry.install.disconnectPending;
}

/**
 * Writability is per resource kind (Feishu sends to chats but only reads documents): one verb when every item
 * allows the same, otherwise the items are grouped by verb.
 */
export function grantLine(entry: ConnectorCatalogEntry, { resources, titles, writable }: GrantedResources): string {
  if (!entry.install) return '未连接';
  if (entry.install.disconnectPending) return DISCONNECT_PENDING;
  if (entry.install.status === 'needs_reauth') return '令牌已失效，请在设置 → 连接里重新填写';
  if (!resources.length) return `未授权任何${entry.resourceLabel}`;
  const count = `${resources.length} 个${entry.resourceLabel}`;
  const canWrite = (id: string) => writable.includes(id);
  if (resources.every(canWrite) || !resources.some(canWrite)) {
    const names = resources.map(id => grantTitle(titles, id));
    return `${grantVerb(canWrite(resources[0]))} ${count}：${names.join('、')}`;
  }
  const group = (write: boolean) => {
    const ids = resources.filter(id => canWrite(id) === write);
    return `${grantVerb(write)} ${ids.length} 个：${ids.map(id => grantTitle(titles, id)).join('、')}`;
  };
  return `${group(true)}；${group(false)}`;
}

/** Some connectors list nothing (dayuan) or not everything (shared Feishu docs); none of this is about a token. */
export function emptyListNote(entry: ConnectorCatalogEntry): string {
  const note = `列表里没有可选的${entry.resourceLabel}`;
  return entry.pastable ? `${note}，可以在下面填写后加入` : note;
}

/**
 * The picker's rows. A granted item the list cannot show (added by pasting, or a group dayuan cannot list) comes
 * first, in grant order, so it can be unticked; it shows the title saved with the grant, or a newer one a check in
 * this picker found, else its id.
 */
export function pickerRows(
  items: readonly ConnectorResource[],
  granted: readonly string[],
  titles: Readonly<Record<string, string>>
): ConnectorResource[] {
  const unlisted = granted.filter(id => !items.some(item => item.id === id));
  return [...unlisted.map(id => ({ id, name: grantTitle(titles, id), private: false, url: '' })), ...items];
}

export function ResourcePicker({ botId, entry, granted, grantedTitles, onSaved, onCancel }: {
  botId: string;
  entry: ConnectorCatalogEntry;
  granted: string[];
  grantedTitles: Readonly<Record<string, string>>;
  onSaved: (grant: GrantedResources) => void;
  onCancel: () => void;
}) {
  const [items, setItems] = useState<ConnectorResource[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [chosen, setChosen] = useState(new Set(granted));
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [pasted, setPasted] = useState('');
  const [checking, setChecking] = useState(false);
  const [pasteError, setPasteError] = useState('');
  const [titles, setTitles] = useState<Record<string, string>>({ ...grantedTitles });
  const pasteErrorId = useId();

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
  // The host opens the pasted link with the connection first; only then is it listed and ticked, still unsaved.
  const add = async () => {
    setChecking(true);
    setPasteError('');
    try {
      const { resource } = await api<{ resource: ConnectorResource }>(
        `/api/connectors/${entry.id}/resources/check`,
        { input: pasted },
        'POST'
      );
      // An already granted item keeps its row and only gains the title the check found.
      if (granted.includes(resource.id)) setTitles(current => ({ ...current, [resource.id]: resource.name }));
      else setItems(current => (current.some(item => item.id === resource.id) ? current : [resource, ...current]));
      setChosen(current => new Set(current).add(resource.id));
      setPasted('');
    } catch (e) {
      setPasteError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  // Saving waits for the host: it checks each newly chosen repository against the token before granting it. It sends
  // the grant this picker opened with, so a change made meanwhile elsewhere (Settings → 权限) is refused, not lost.
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await api<GrantedResources>(
        `/api/bots/${botId}/connectors/${entry.id}`,
        { resources: [...chosen], expected: granted },
        'PUT'
      );
      onSaved(saved);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const shown = pickerRows(items, granted, titles);

  return (
    <div className="connector-picker">
      <div className="connector-picker-list">
        {shown.map(item => (
          <label key={item.id}>
            <input type="checkbox" checked={chosen.has(item.id)} onChange={() => toggle(item.id)} />
            <span>{item.name}</span>
            {item.private && <small>私有</small>}
          </label>
        ))}
        {!busy && shown.length === 0 && !error && <small>{emptyListNote(entry)}</small>}
        {hasMore && (
          <button type="button" className="settings-button" disabled={busy} onClick={() => void load(page + 1)}>加载更多</button>
        )}
      </div>
      <form
        className="connector-picker-paste"
        onSubmit={event => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          aria-label={entry.pasteHint ?? `粘贴${entry.resourceLabel}的链接或 ID`}
          placeholder={entry.pasteHint ?? '粘贴链接或 ID'}
          value={pasted}
          maxLength={RESOURCE_INPUT_CHARACTERS}
          aria-describedby={pasteError ? pasteErrorId : undefined}
          onChange={event => {
            setPasted(event.target.value);
            setPasteError('');
          }}
        />
        <button type="submit" className="settings-button" disabled={checking || !pasted.trim()}>
          {checking ? '检查中…' : '加入列表'}
        </button>
      </form>
      {pasteError && <p className="error" id={pasteErrorId} role="alert">{pasteError}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="connector-form-actions">
        <button type="button" className="settings-button" onClick={onCancel}>取消</button>
        <button type="button" className="settings-button primary" disabled={busy || checking} onClick={() => void save()}>
          保存
        </button>
      </div>
    </div>
  );
}

/** Bot details → 工作应用: which repositories this assistant may read and propose writes to. */
export function BotConnectors({ botId, disabled }: { botId: string; disabled: boolean }) {
  const [connectors, setConnectors] = useState<ConnectorCatalogEntry[]>([]);
  const [grants, setGrants] = useState<Record<string, GrantedResources>>({});
  const [picking, setPicking] = useState<string>();
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const catalog = (await api<{ connectors: ConnectorCatalogEntry[] }>('/api/connectors')).connectors;
      const pairs = await Promise.all(catalog.filter(c => c.install).map(async c =>
        [c.id, await api<GrantedResources>(`/api/bots/${botId}/connectors/${c.id}`)] as const));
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
          const grant = grants[entry.id] ?? { resources: [], titles: {}, writable: [] };
          const usable = connectorUsable(entry);
          return (
            <div className="panel-row connector-row" key={entry.id}>
              <span className="panel-row-main">
                <span className="panel-row-title">{entry.name}</span>
                <small>{grantLine(entry, grant)}</small>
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
                  granted={grant.resources}
                  grantedTitles={grant.titles}
                  onCancel={() => setPicking(undefined)}
                  onSaved={grant => {
                    setGrants({ ...grants, [entry.id]: grant });
                    setPicking(undefined);
                  }}
                />
              )}
            </div>
          );
        })}
        <p className="panel-card-note">要发送或新建内容时会先生成确认卡，你确认后才发送。</p>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </section>
  );
}
