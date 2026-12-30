import { useCallback, useEffect, useState } from 'react';
import type { WebSearchService } from '../../src/connectors/web-search';
import type { ChainProviderId, SearchOutcome } from '../../src/connectors/search-chain';
import { api } from './api';
import { SEARCH_DAILY_MAX } from '../../src/contracts/search';

type SearchState = ReturnType<WebSearchService['describe']> & {
  usage?: { today: number; dailyLimit: number };
  active?: { provider: ChainProviderId; name: string } | null;
  lastOutcome?: SearchOutcome | null;
  failing?: ChainProviderId[];
};

const INTRO =
  '开启了“读取公开网页”的助手不填密钥也能联网搜索：先用已连接的 MiniMax 或智谱模型账号，没有时用 Exa 公共搜索。' +
  '也可以填自己的搜索服务密钥，填了就优先用它；密钥只保存在这台电脑上，不会发给模型。' +
  '填 DeepSeek 密钥时，直接读不了的网页（被拒绝或需要脚本渲染）也会交给 DeepSeek 读取，同样计入每日上限。' +
  '用模型账号搜索会占用该账号的套餐额度，部分服务可能按次计费。';
const USER_KEY_FAILED = '你填写的密钥上次搜索失败，暂时改用其他服务；可以检查或更换密钥。';
const LAST_SEARCH_FAILED = '上次搜索没有成功，下次会自动换用其他服务。';

type SearchSettingsViewProps = {
  state?: SearchState;
  editing?: string;
  busy: boolean;
  error: string;
  onEdit: (provider?: string) => void;
  onConnect: (provider: string, key: string) => void;
  onDisconnect: () => void;
  onLimit: (dailyLimit: number) => void;
};

function DailyLimit({ usage, busy, onLimit }: {
  usage: { today: number; dailyLimit: number };
  busy: boolean;
  onLimit: (dailyLimit: number) => void;
}) {
  const [limit, setLimit] = useState(String(usage.dailyLimit));
  const value = Number(limit);
  // An empty box is not 0: clearing it must not quietly turn search off.
  const valid = limit.trim() !== '' && Number.isInteger(value) && value >= 0 && value <= SEARCH_DAILY_MAX;
  return (
    <form
      className="settings-row search-limit"
      onSubmit={event => {
        event.preventDefault();
        if (valid) onLimit(value);
      }}
    >
      <div className="settings-row-text">
        <strong>每日上限</strong>
        <small>今天已搜索 {usage.today} / {usage.dailyLimit} 次；用你的密钥或模型账号搜索时，也会占用那边的额度</small>
      </div>
      <div className="settings-row-control">
        <input
          type="number"
          min={0}
          max={SEARCH_DAILY_MAX}
          aria-label="每日联网搜索上限"
          value={limit}
          onChange={event => setLimit(event.target.value)}
        />
        <button type="submit" className="settings-button" disabled={busy || !valid || value === usage.dailyLimit}>保存</button>
      </div>
    </form>
  );
}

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
  const { state, editing, busy, error, onEdit, onConnect, onDisconnect, onLimit } = props;
  // One form at a time, and none when the host was started with a fixed provider.
  const locked = busy || editing !== undefined || Boolean(state?.overridden);
  // One note about the last failure: the user's own key is the more useful thing to point at.
  const failureNote = state?.failing?.includes('user')
    ? USER_KEY_FAILED
    : state?.lastOutcome?.reason === 'rate_limit' && state.failing?.includes('exa')
      ? 'Exa 公共搜索已限流，稍后可重试。也可以连接其他搜索服务。'
      : state?.lastOutcome?.state === 'failed'
        ? LAST_SEARCH_FAILED
        : undefined;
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
                {connected && state.problem ? (
                  <small className="settings-warning">已连接，但上次搜索失败：{state.problem}</small>
                ) : (
                  <small>{connected ? '已连接，助手搜索时使用它' : provider.note}</small>
                )}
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
        {state?.usage && <DailyLimit key={state.usage.dailyLimit} usage={state.usage} busy={busy} onLimit={onLimit} />}
      </div>
      {state?.overridden && <p className="settings-note">这台宿主启动时用环境变量指定了搜索服务，这里的设置不会生效。</p>}
      {state?.active && !state.overridden && (
        <p className="settings-note">现在使用：{state.active.name}。搜索词会发送给它。</p>
      )}
      {failureNote && !state?.overridden && <p className="settings-note">{failureNote}</p>}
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
      onLimit={dailyLimit => void run(() => api<SearchState>('/api/search/budget', { dailyLimit }, 'PUT'))}
    />
  );
}
