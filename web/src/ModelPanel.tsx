import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  disconnectFreeModel,
  readFreeUsage,
  redeemFreeModel,
  type FreeModelStatus,
  type FreeUsage,
} from './api';
import { eventsTouch, subscribeProductEvents } from './events';
import { TIER_LABELS } from './ModelUsage';
import { useSettingsHooks } from './settings-context';
import { MagpieConnection } from './MagpieConnection';

type Tier = keyof typeof TIER_LABELS;
type Candidate = { providerId: string; modelId: string };
export type ConnectionStatus = 'disconnected' | 'connected' | 'needs_reauth';
export type ConnectionInfo = {
  providerId: string;
  name: string;
  authTypes: { type: 'oauth' | 'api_key'; name: string; subscription: boolean }[];
  status: ConnectionStatus;
  connectedType?: 'oauth' | 'api_key';
};
export type LoginInfo = { status: string; url?: string; message?: string; host?: string; providerId?: string };
export type ModelState = {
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
  magpie?: { baseUrl: string; modelCount: number; catalogError?: string };
  free: FreeModelStatus;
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
const FREE_TITLE = '使用 Dailybot 免费模型';
const FREE_PRIVACY_NOTICE = '免费模型的请求会经过 Dailybot 服务器转发给 MiniMax。服务器只记录次数和 token 用量，不保存对话内容。'
  + '连接自己的模型后，请求将直接发往你选择的服务。';
const FREE_NOT_OPEN = '免费模型暂未开放';
const FREE_STATUS_LABELS: Record<FreeModelStatus['status'], string> = {
  connected: '已连接',
  needs_reauth: '需要重新输入邀请码',
  disconnected: '未连接',
};
const FREE_SERVICE_LABELS: Record<Extract<FreeUsage, { available: true }>['service'], string> = {
  ok: '服务正常',
  exhausted: '服务今日已满',
  paused: '服务暂停',
};

function ApiKeyForm({ name, busy, onSubmit }: { name: string; busy: boolean; onSubmit: (key: string) => Promise<boolean> }) {
  const [key, setKey] = useState('');
  return (
    <form
      className="api-key-form"
      onSubmit={e => {
        e.preventDefault();
        void onSubmit(key).then(saved => {
          if (saved) setKey('');
        });
      }}
    >
      <label>
        {name} API key
        <input type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)} />
      </label>
      <button disabled={busy || !key}>保存 API key</button>
    </form>
  );
}

function PendingLogin(props: {
  login: LoginInfo;
  busy: boolean;
  onCallback: (callbackUrl: string) => Promise<boolean>;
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
            void props.onCallback(callbackUrl).then(saved => {
              if (saved) setCallbackUrl('');
            });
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
  onApiKey: (key: string) => Promise<boolean>;
  onDisconnect: () => void;
  onCallback: (callbackUrl: string) => Promise<boolean>;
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

function InviteCodeForm({ busy, onRedeem }: { busy: boolean; onRedeem: (code: string) => Promise<void> }) {
  const [code, setCode] = useState('');
  return (
    <form
      className="free-invite-form"
      onSubmit={e => {
        e.preventDefault();
        void onRedeem(code.trim());
      }}
    >
      <label>
        邀请码
        <input
          autoComplete="off"
          spellCheck={false}
          value={code}
          onChange={e => setCode(e.target.value)}
        />
      </label>
      <button disabled={busy || !code.trim()}>兑换</button>
    </form>
  );
}

type FreeModelCardProps = {
  free: FreeModelStatus;
  busy: boolean;
  error: string;
  onRedeem: (code: string) => Promise<void>;
  onDisconnect: () => void;
};

// Without a gateway there is nothing to redeem against, so the card only says so and offers no action.
export function FreeModelCard({ free, busy, error, onRedeem, onDisconnect }: FreeModelCardProps) {
  if (!free.available) {
    return (
      <div className="free-model-card">
        <strong>{FREE_TITLE}</strong>
        <p className="small muted">{FREE_NOT_OPEN}</p>
      </div>
    );
  }
  return (
    <div className="free-model-card">
      <div className="connection-row-heading">
        <strong>{FREE_TITLE}</strong>
        <span className={`connection-status ${free.status}`}>{FREE_STATUS_LABELS[free.status]}</span>
      </div>
      <p className="small muted">{FREE_PRIVACY_NOTICE}</p>
      {free.status !== 'connected' && <InviteCodeForm busy={busy} onRedeem={onRedeem} />}
      {free.status !== 'disconnected' && (
        <div className="connection-actions">
          <button disabled={busy} onClick={onDisconnect}>断开</button>
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}

/** Nothing is shown until usage arrives, and an unreadable answer shows the reason instead of an old count. */
export function FreeUsageRow({ usage }: { usage?: FreeUsage }) {
  if (!usage) return null;
  if (!usage.available) return <p className="free-usage-row muted">{usage.message}</p>;
  return (
    <p className="free-usage-row">
      {`免费模型今日已用 ${usage.used} / ${usage.limit} 次 · ${FREE_SERVICE_LABELS[usage.service]}`}
    </p>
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

export function UsageSettings() {
  const { onModelsChanged: onChanged } = useSettingsHooks();
  const [state, setState] = useState<ModelState>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [dailyLimit, setDailyLimit] = useState(100);
  const [taskLimit, setTaskLimit] = useState(12);
  const [maxConcurrent, setMaxConcurrent] = useState(2);
  const [autoSummary, setAutoSummary] = useState(false);
  const [freeError, setFreeError] = useState('');
  const [freeUsage, setFreeUsage] = useState<FreeUsage>();
  const freeConnected = state?.free.available === true && state.free.status === 'connected';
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
  useEffect(() => {
    setFreeUsage(undefined);
    if (!freeConnected) return;
    let active = true;
    void readFreeUsage().then(usage => {
      if (active) setFreeUsage(usage);
    });
    return () => {
      active = false;
    };
  }, [freeConnected]);
  async function freeAction(run: () => Promise<ModelState>) {
    setBusy(true);
    setFreeError('');
    try {
      setState(await run());
      onChanged();
    } catch (e) {
      setFreeError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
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
    c => !query || c.name.toLowerCase().includes(query) || c.providerId.toLowerCase().includes(query),
  );
  const budget = (event: FormEvent) => {
    event.preventDefault();
    void action('/api/models/budget', {
      dailyLiveRequests: dailyLimit,
      perTaskRequests: taskLimit,
      maxConcurrentRequests: maxConcurrent,
    }).then(saved => {
      if (saved) budgetDirty.current = false;
    });
  };
  const toggleSummary = () => {
    contextDirty.current = true;
    const next = !autoSummary;
    setAutoSummary(next);
    void action('/api/models/context', { autoSummary: next }).then(saved => {
      if (saved) contextDirty.current = false;
    });
  };
  if (!state) return error ? <p className="error" role="alert">{error}</p> : <p className="settings-note">{LOADING}</p>;
  return (
    <>
      {state.free.available && (
        <section className="settings-group">
          <h3>免费模型</h3>
          <div className="settings-card settings-card-padded">
            <FreeModelCard
              free={state.free}
              busy={busy}
              error={freeError}
              onRedeem={code => freeAction(() => redeemFreeModel<ModelState>(code))}
              onDisconnect={() => void freeAction(() => disconnectFreeModel<ModelState>())}
            />
            {freeConnected && <FreeUsageRow usage={freeUsage} />}
          </div>
        </section>
      )}
      <section className="settings-group">
        <h3>今天</h3>
        <div className="settings-card settings-card-padded"><ConnectionsOverview state={state} /></div>
      </section>
      <section className="settings-group">
        <h3>模型服务</h3>
        <div className="settings-card">
          <label className="settings-row settings-search">
            <span className="settings-row-text"><strong>查找模型服务</strong></span>
            <input type="search" value={search} onChange={e => setSearch(e.target.value)} />
          </label>
          <ul className="connection-list">
            {visible.map(connection => connection.providerId === 'magpie' ? (
              <MagpieConnection
                key={connection.providerId}
                connection={connection}
                magpie={state.magpie}
                busy={busy}
                onBusyChanged={setBusy}
                onStateChanged={next => {
                  setState(next);
                  onChanged();
                }}
              />
            ) : (
              <ConnectionRow
                key={connection.providerId}
                connection={connection}
                busy={busy}
                login={state.login}
                onLogin={() => void action(`${connectionUrl(connection.providerId)}/login`, { type: 'oauth' })}
                onApiKey={key => action(`${connectionUrl(connection.providerId)}/api-key`, { key })}
                onDisconnect={() => void action(connectionUrl(connection.providerId), undefined, 'DELETE')}
                onCallback={callbackUrl => action(`${connectionUrl(connection.providerId)}/login/callback`, { callbackUrl })}
                onCancel={() => void action(`${connectionUrl(connection.providerId)}/login/cancel`, {})}
              />
            ))}
          </ul>
        </div>
      </section>
      <form className="settings-group" onSubmit={budget}>
        <h3>预算</h3>
        <div className="settings-card">
          <BudgetRow
            label="每日真实请求上限"
            hint="上海时间 0 点重置；设为 0 会停止真实请求，失败的请求也计入"
            value={dailyLimit}
            min={0}
            max={100000}
            onChange={value => { budgetDirty.current = true; setDailyLimit(value); }}
          />
          <BudgetRow
            label="每个任务上限"
            hint="新任务使用；正在执行的任务保留提交时的上限"
            value={taskLimit}
            min={1}
            max={1000}
            onChange={value => { budgetDirty.current = true; setTaskLimit(value); }}
          />
          <BudgetRow
            label="同时进行的请求"
            hint="1–8，默认 2"
            value={maxConcurrent}
            min={1}
            max={8}
            onChange={value => { budgetDirty.current = true; setMaxConcurrent(value); }}
          />
          <div className="settings-row">
            <div className="settings-row-text"><small>修改后保存才生效</small></div>
            <div className="settings-row-control"><button className="settings-button" disabled={busy}>保存预算</button></div>
          </div>
        </div>
      </form>
      <section className="settings-group">
        <h3>上下文</h3>
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-row-text">
              <strong>长对话自动摘要</strong>
              <small>历史超过 40 条时自动生成摘要并缩短，会消耗请求预算</small>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="switch"
                role="switch"
                aria-checked={autoSummary}
                aria-label="长对话自动摘要"
                disabled={busy}
                onClick={toggleSummary}
              />
            </div>
          </div>
        </div>
      </section>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

type BudgetRowProps = { label: string; hint: string; value: number; min: number; max: number; onChange: (value: number) => void };

function BudgetRow({ label, hint, value, min, max, onChange }: BudgetRowProps) {
  return (
    <label className="settings-row">
      <span className="settings-row-text"><strong>{label}</strong><small>{hint}</small></span>
      <span className="settings-row-control">
        <input type="number" min={min} max={max} step={1} required value={value} onChange={e => onChange(Number(e.target.value))} />
      </span>
    </label>
  );
}
