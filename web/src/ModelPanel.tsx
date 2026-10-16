import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { eventsTouch, subscribeProductEvents } from './events';
import { TIER_LABELS } from './ModelUsage';

type Tier = keyof typeof TIER_LABELS;
type Candidate = { providerId: string; modelId: string };
type ConnectionStatus = 'disconnected' | 'connected' | 'needs_reauth';
export type ConnectionInfo = {
  providerId: string;
  name: string;
  authTypes: { type: 'oauth' | 'api_key'; name: string; subscription: boolean }[];
  status: ConnectionStatus;
  connectedType?: 'oauth' | 'api_key';
};
export type LoginInfo = { status: string; url?: string; message?: string; host?: string; providerId?: string };
type ModelState = {
  connections: ConnectionInfo[];
  routing: Partial<Record<Tier, Candidate>>;
  liveLimit: number;
  liveUsed: number;
  lifetimeLiveUsed?: number;
  maxConcurrentRequests?: number;
  autoSummary?: boolean;
  budget: {
    dailyLiveRequests: number;
    perTaskRequests: number;
  };
  login: LoginInfo;
  catalogError?: string;
};

const TIERS: Tier[] = ['strong', 'fast', 'economy'];
const STATUS_LABELS: Record<ConnectionStatus, string> = {
  connected: '已连接',
  needs_reauth: '需要重新连接',
  disconnected: '未连接',
};
const EMPTY_CONNECTIONS = '还没有连接模型账号，任务将以模拟模式运行。';
const LOADING = '正在读取模型连接…';
const ROUTING_NOTE = '系统按任务自动选用模型，并在失败时依次降级；这里只读，不能手动指定。';

function ApiKeyForm({ name, busy, onSubmit }: { name: string; busy: boolean; onSubmit: (key: string) => Promise<void> }) {
  const [key, setKey] = useState('');
  return (
    <form
      className="api-key-form"
      onSubmit={e => {
        e.preventDefault();
        const value = key;
        setKey('');
        void onSubmit(value);
      }}
    >
      <label>
        {name} API key
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={e => setKey(e.target.value)}
        />
      </label>
      <button disabled={busy || !key}>保存 API key</button>
    </form>
  );
}

function PendingLogin(props: {
  login: LoginInfo;
  busy: boolean;
  onCallback: (callbackUrl: string) => void;
  onCancel: () => void;
}) {
  const [callbackUrl, setCallbackUrl] = useState('');
  const { login } = props;
  return (
    <div className="pending-login">
      <p>{login.message}</p>
      {login.url && (
        <a className="auth-link" href={login.url} target="_blank" rel="noreferrer">
          打开授权页面
        </a>
      )}
      {login.host && <p className="small muted">将前往 {login.host}</p>}
      <details className="manual-auth">
        <summary>授权后没有自动返回？</summary>
        <label>
          粘贴浏览器最后的回调地址
          <input type="password" autoComplete="off" value={callbackUrl} onChange={e => setCallbackUrl(e.target.value)} />
        </label>
        <button
          disabled={!callbackUrl || props.busy}
          onClick={() => {
            props.onCallback(callbackUrl);
            setCallbackUrl('');
          }}
        >
          完成回调
        </button>
      </details>
      <button className="text-button small" onClick={props.onCancel}>
        取消这次登录
      </button>
    </div>
  );
}

export function ConnectionRow(props: {
  connection: ConnectionInfo;
  busy: boolean;
  login: LoginInfo;
  onLogin: () => void;
  onApiKey: (key: string) => Promise<void>;
  onDisconnect: () => void;
  onCallback: (callbackUrl: string) => void;
  onCancel: () => void;
}) {
  const { connection, login } = props;
  const oauth = connection.authTypes.find(auth => auth.type === 'oauth');
  const apiKey = connection.authTypes.find(auth => auth.type === 'api_key');
  const pending = login.status === 'pending' && login.providerId === connection.providerId;
  const failed = login.status === 'failed' && login.providerId === connection.providerId;
  const connected = connection.status !== 'disconnected';
  const oauthLabel = connection.status === 'needs_reauth' ? '重新连接' : oauth?.subscription ? '用订阅登录' : '授权登录';
  return (
    <li className="connection-row">
      <div className="connection-row-heading">
        <strong>{connection.name}</strong>
        <span className={`connection-status ${connection.status}`}>{STATUS_LABELS[connection.status]}</span>
      </div>
      <div className="connection-actions">
        {oauth && !pending && connection.status !== 'connected' && connection.connectedType !== 'api_key' && (
          <button disabled={props.busy || login.status === 'pending'} onClick={props.onLogin}>
            {oauthLabel}
          </button>
        )}
        {connected && (
          <button disabled={props.busy} onClick={props.onDisconnect}>
            断开
          </button>
        )}
      </div>
      {pending && <PendingLogin login={login} busy={props.busy} onCallback={props.onCallback} onCancel={props.onCancel} />}
      {failed && <p className="error small">{login.message}</p>}
      {apiKey && connection.status !== 'connected' && (
        <details className="api-key-details">
          <summary>{connection.status === 'needs_reauth' ? '重新填写 API key' : '填写 API key'}</summary>
          <ApiKeyForm name={connection.name} busy={props.busy} onSubmit={props.onApiKey} />
        </details>
      )}
    </li>
  );
}

export function ConnectionsOverview({ state }: { state: ModelState }) {
  const anyConnected = state.connections.some(c => c.status !== 'disconnected');
  const anyRouted = TIERS.some(tier => state.routing[tier]);
  return (
    <>
      {state.catalogError && (
        <p className="error" role="alert">
          {state.catalogError}
        </p>
      )}
      <div className="connection-summary">
        <p>
          今日真实请求：{state.liveUsed} / {state.liveLimit} 次
        </p>
        <p className="small muted">累计真实请求 {state.lifetimeLiveUsed ?? 0} 次</p>
      </div>
      <RoutingSummary routing={state.routing} />
      {!anyConnected && !anyRouted && <p className="small muted">{EMPTY_CONNECTIONS}</p>}
    </>
  );
}

function RoutingSummary({ routing }: { routing: ModelState['routing'] }) {
  return (
    <div className="routing-summary">
      <h3>当前自动选用</h3>
      <dl>
        {TIERS.map(tier => {
          const candidate = routing[tier];
          return (
            <div key={tier}>
              <dt>{TIER_LABELS[tier]}</dt>
              <dd>{candidate ? `${candidate.modelId} · ${candidate.providerId}` : '未连接'}</dd>
            </div>
          );
        })}
      </dl>
      <p className="small muted">{ROUTING_NOTE}</p>
    </div>
  );
}

export function ModelPanel({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [state, setState] = useState<ModelState>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [dailyLimit, setDailyLimit] = useState(100);
  const [taskLimit, setTaskLimit] = useState(12);
  const [maxConcurrent, setMaxConcurrent] = useState(2);
  const [autoSummary, setAutoSummary] = useState(false);
  const budgetDirty = useRef(false);
  const contextDirty = useRef(false);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const poll = () =>
      api<ModelState>('/api/models')
        .then(s => {
          if (!active) return;
          setState(s);
          if (!budgetDirty.current) {
            setDailyLimit(s.budget.dailyLiveRequests);
            setTaskLimit(s.budget.perTaskRequests);
            setMaxConcurrent(s.maxConcurrentRequests ?? 2);
          }
          if (!contextDirty.current) {
            setAutoSummary(Boolean(s.autoSummary));
          }
        })
        .catch(e => {
          if (active) setError(e.message);
        });

    const resetTimer = (connected: boolean) => {
      if (timer) window.clearInterval(timer);
      const intervalMs = connected ? 30000 : 1000;
      timer = window.setInterval(() => {
        if (!document.hidden) void poll();
      }, intervalMs);
    };

    void poll();
    resetTimer(false);

    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (!active) return;
        if (eventsTouch(events, { types: ['settings.updated'] })) {
          void poll();
        }
      },
      onReset() {
        if (!active) return;
        void poll();
      },
      onConnection(connected) {
        if (!active) return;
        resetTimer(connected);
      },
    });

    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
      unsubscribe();
    };
  }, []);
  async function action(url: string, body?: unknown, method = 'POST') {
    setBusy(true);
    setError('');
    try {
      await api(url, body, method);
      setState(await api<ModelState>('/api/models'));
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const connectionUrl = (providerId: string) => `/api/models/connections/${providerId}`;
  const query = search.trim().toLowerCase();
  const visible = (state?.connections ?? []).filter(
    c => !query || c.name.toLowerCase().includes(query) || c.providerId.toLowerCase().includes(query)
  );
  return (
    <div className="modal-backdrop">
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="model-title">
        <button className="close" aria-label="关闭模型设置" onClick={onClose}>
          ×
        </button>
        <h2 id="model-title">模型连接</h2>
        <p className="muted">连接模型账号后，Dailybot 会为每个任务自动选用合适的模型。授权由 Pi 处理。</p>
        {!state && !error && <p className="small muted">{LOADING}</p>}
        {state && <ConnectionsOverview state={state} />}
        {state && <h3>模型服务</h3>}
        {state && (
          <label>
            搜索模型服务
            <input type="search" value={search} onChange={e => setSearch(e.target.value)} />
          </label>
        )}
        <ul className="connection-list">
          {visible.map(connection => (
            <ConnectionRow
              key={connection.providerId}
              connection={connection}
              busy={busy}
              login={state?.login ?? { status: 'idle' }}
              onLogin={() => void action(`${connectionUrl(connection.providerId)}/login`, { type: 'oauth' })}
              onApiKey={async key => {
                await action(`${connectionUrl(connection.providerId)}/api-key`, { key });
              }}
              onDisconnect={() => void action(connectionUrl(connection.providerId), undefined, 'DELETE')}
              onCallback={callbackUrl => void action(`${connectionUrl(connection.providerId)}/login/callback`, { callbackUrl })}
              onCancel={() => void action(`${connectionUrl(connection.providerId)}/login/cancel`, {})}
            />
          ))}
        </ul>
        <form
          className="model-budget-form"
          onSubmit={e => {
            e.preventDefault();
            void action('/api/models/budget', {
              dailyLiveRequests: dailyLimit,
              perTaskRequests: taskLimit,
              maxConcurrentRequests: maxConcurrent,
            }).then(saved => {
              if (saved) budgetDirty.current = false;
            });
          }}
        >
          <h3>请求预算</h3>
          <div className="model-budget-fields">
            <label>
              每日真实请求上限
              <input
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                value={dailyLimit}
                onChange={e => {
                  budgetDirty.current = true;
                  setDailyLimit(Number(e.target.value));
                }}
              />
            </label>
            <label>
              每个任务请求上限
              <input
                type="number"
                min={1}
                max={1000}
                step={1}
                required
                value={taskLimit}
                onChange={e => {
                  budgetDirty.current = true;
                  setTaskLimit(Number(e.target.value));
                }}
              />
            </label>
            <label>
              最大并发请求数
              <input
                type="number"
                min={1}
                max={8}
                step={1}
                required
                value={maxConcurrent}
                onChange={e => {
                  budgetDirty.current = true;
                  setMaxConcurrent(Number(e.target.value));
                }}
              />
            </label>
          </div>
          <p className="small muted">
            每天按上海时间 00:00 重置今日计数，累计计数保留。失败的真实请求也计入预算。每日上限设为 0
            会停止真实请求；预算持久保存，新任务使用当前的每任务上限；并发控制同时发起的模型请求数（1–8，默认 2），聊天优先出队。
          </p>
          <button className="primary wide" disabled={busy || !state}>
            保存预算
          </button>
        </form>
        <div className="model-context-section">
          <h3>上下文管理</h3>
          <label className="model-context-toggle">
            <input
              type="checkbox"
              checked={autoSummary}
              disabled={busy || !state}
              onChange={e => {
                contextDirty.current = true;
                const next = e.target.checked;
                setAutoSummary(next);
                void action('/api/models/context', { autoSummary: next }).then(saved => {
                  if (saved) contextDirty.current = false;
                });
              }}
            />
            Bot 滚动摘要
          </label>
          <p className="small muted">
            开启后，当历史消息超过 40 条时自动生成摘要并缩短历史记录，会消耗模型请求预算。
          </p>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
