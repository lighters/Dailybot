import { useCallback, useEffect, useState } from 'react';
import type { WebSearchService } from '../../src/connectors/web-search';
import { api } from './api';

type SearchState = ReturnType<WebSearchService['describe']>;

const INTRO =
  '连接后，开启了“读取公开网页”的助手可以联网搜索，回答附上来源链接。' +
  '需要你自己在服务商处申请密钥（都有免费额度）；密钥只保存在这台电脑上，不会发给模型。';

type SearchSettingsViewProps = {
  state?: SearchState;
  editing?: string;
  busy: boolean;
  error: string;
  onEdit: (provider?: string) => void;
  onConnect: (provider: string, key: string) => void;
  onDisconnect: () => void;
};

function KeyForm({ provider, keyUrl, busy, onCancel, onSubmit }: {
  provider: string;
  keyUrl: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (key: string) => void;
}) {
  const [key, setKey] = useState('');
  return (
    <form
      className="connector-form"
      onSubmit={event => {
        event.preventDefault();
        if (key.trim()) onSubmit(key.trim());
      }}
    >
      <label>
        <span>{provider} 密钥</span>
        <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={e => setKey(e.target.value)} />
      </label>
      <small>
        连接时会用这个密钥试搜一次，确认可用。 <a href={keyUrl} target="_blank" rel="noreferrer">去申请密钥</a>
      </small>
      <div className="connector-form-actions">
        <button type="button" className="settings-button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" className="settings-button primary" disabled={!key.trim() || busy}>
          {busy ? '正在验证…' : '验证并连接'}
        </button>
      </div>
    </form>
  );
}

export function SearchSettingsView(props: SearchSettingsViewProps) {
  const { state, editing, busy, error, onEdit, onConnect, onDisconnect } = props;
  // One form at a time, and none when the host was started with a fixed provider.
  const locked = busy || editing !== undefined || Boolean(state?.overridden);
  return (
    <section className="settings-group">
      <h3>联网搜索</h3>
      <p className="settings-note">{INTRO}</p>
      <div className="settings-card">
        {!state && <p className="settings-note">正在读取…</p>}
        {state?.providers.map(provider => {
          const connected = state.current?.provider === provider.id;
          return (
            <div className="settings-row connector-row" key={provider.id}>
              <div className="settings-row-text">
                <strong>{provider.name}</strong>
                <small>{connected ? '已连接，助手搜索时使用它' : provider.note}</small>
              </div>
              {editing !== provider.id && (
                <div className="settings-row-control">
                  {connected && (
                    <button className="settings-button" disabled={locked} onClick={onDisconnect}>断开</button>
                  )}
                  <button className="settings-button" disabled={locked} onClick={() => onEdit(provider.id)}>
                    {connected ? '更换密钥' : '连接'}
                  </button>
                </div>
              )}
              {editing === provider.id && (
                <KeyForm
                  provider={provider.name}
                  keyUrl={provider.keyUrl}
                  busy={busy}
                  onCancel={() => onEdit(undefined)}
                  onSubmit={key => onConnect(provider.id, key)}
                />
              )}
            </div>
          );
        })}
      </div>
      {state?.overridden && <p className="settings-note">这台宿主启动时用环境变量指定了搜索服务，这里的设置不会生效。</p>}
      {state && !state.current && !state.overridden && (
        <p className="settings-note">现在还没有连接搜索服务，助手只能读取你给出的网页链接。</p>
      )}
      {state?.current && <p className="settings-note">同一时间只用一个搜索服务；连接另一个会替换当前的。</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** Settings → 连接 → 联网搜索. The key is sent once to the host and never comes back. */
export function SearchSettings() {
  const [state, setState] = useState<SearchState>();
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      setState(await api<SearchState>('/api/search'));
    } catch (e) {
      setError(`读取搜索服务状态失败：${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The form closes only after the host accepted the key, so a rejected key stays editable.
  async function run(action: () => Promise<SearchState>, done?: () => void) {
    setBusy(true);
    setError('');
    try {
      setState(await action());
      done?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SearchSettingsView
      state={state}
      editing={editing}
      busy={busy}
      error={error}
      onEdit={setEditing}
      onConnect={(provider, key) =>
        void run(() => api<SearchState>('/api/search', { provider, key }, 'PUT'), () => setEditing(undefined))
      }
      onDisconnect={() => void run(() => api<SearchState>('/api/search', undefined, 'DELETE'))}
    />
  );
}
