import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Select, SelectContent, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import type { ModelPreference } from '../../src/models/routing/policy';
import {
  api,
  ApiError,
  disconnectFreeModel,
  readFreeUsage,
  redeemFreeModel,
  type FreeModelStatus,
  type FreeUsage,
  type ModelAvailability,
} from './api';
import { ModelConnectionStatus } from './ModelConnectionStatus';
import { SettingsGroup, SettingsNotice, SettingsRow } from './SettingsGroup';
import { SettingsButton } from './SettingsButton';
import { eventsTouch, subscribeProductEvents } from './events';
import { TIER_LABELS } from './ModelUsage';
import { useSettingsHooks } from './settings-context';
import { MagpieConnection } from './MagpieConnection';
import { EnterpriseModel } from './EnterpriseModel';
import { Icon } from './icons';

type Tier = keyof typeof TIER_LABELS;
type Candidate = { providerId: string; modelId: string };
type ModelChoice = ModelPreference & { providerName: string };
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
  modelPreference?: ModelPreference | null;
  modelChoices?: ModelChoice[];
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
  enterprise?: FreeModelStatus & { mode?: 'gateway' | 'fixed' };
  availability?: ModelAvailability;
};

const TIERS: Tier[] = ['strong', 'fast', 'economy'];
const EMPTY_CONNECTIONS = '还没有连接模型服务，连接后即可开始真实任务。';
const LOADING = '正在读取模型连接…';
const ROUTING_NOTE = '系统按任务档位自动选用模型，并在失败时依次降级。';
const MANUAL_MODEL_NOTE = '工作区的新任务固定使用此模型，包括计划和摘要。';
const AUTO_MODEL_OPTION = { value: 'auto', label: '自动选择' };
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
  const helpId = useId();
  return (
    <form
      className="api-key-form connector-form"
      onSubmit={e => {
        e.preventDefault();
        void onSubmit(key).then(saved => {
          if (saved) setKey('');
        });
      }}
    >
      <label>
        {name} API Key
        <input
          type="password"
          autoComplete="off"
          placeholder="粘贴 API Key"
          aria-describedby={helpId}
          value={key}
          onChange={e => setKey(e.target.value)}
        />
      </label>
      <small id={helpId}>通过测试后才保存密钥。</small>
      <SettingsButton type="submit" className="primary" disabled={busy || !key}>连接并验证</SettingsButton>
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
      {login.message && <SettingsNotice>{login.message}</SettingsNotice>}
      {login.url && (
        <SettingsButton className="primary" render={<a href={login.url} target="_blank" rel="noreferrer" />}>
          打开授权页面
        </SettingsButton>
      )}
      {login.host && <p className="small muted">将前往 {login.host}</p>}
      <details className="manual-auth">
        <summary>授权后没有自动返回？</summary>
        <div className="connector-form">
          <label>
            粘贴浏览器最后的回调地址
            <input type="password" autoComplete="off" value={callbackUrl} onChange={e => setCallbackUrl(e.target.value)} />
          </label>
          <SettingsButton
            disabled={!callbackUrl || props.busy}
            onClick={() => {
              void props.onCallback(callbackUrl).then(saved => {
                if (saved) setCallbackUrl('');
              });
            }}
          >
            完成回调
          </SettingsButton>
        </div>
      </details>
      <SettingsButton onClick={props.onCancel}>
        取消这次登录
      </SettingsButton>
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
      <SettingsRow className="model-service-heading" title={connection.name}>
        <ModelConnectionStatus status={pending ? 'pending' : connection.status} />
      </SettingsRow>
      <div className="connection-actions">
        {oauth && !pending && connection.status !== 'connected' && connection.connectedType !== 'api_key' && (
          <SettingsButton disabled={props.busy || login.status === 'pending'} onClick={props.onLogin}>
            {oauthLabel}
          </SettingsButton>
        )}
        {connected && (
          <SettingsButton disabled={props.busy} onClick={props.onDisconnect}>
            断开
          </SettingsButton>
        )}
      </div>
      {pending && <PendingLogin login={login} busy={props.busy} onCallback={props.onCallback} onCancel={props.onCancel} />}
      {failed && <SettingsNotice error>{login.message}</SettingsNotice>}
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
      <SettingsButton type="submit" className="primary" disabled={busy || !code.trim()}>兑换</SettingsButton>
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
      <SettingsRow className="model-service-heading" title={FREE_TITLE}>
        <ModelConnectionStatus status={free.status} label={FREE_STATUS_LABELS[free.status]} />
      </SettingsRow>
      <p className="small muted">{FREE_PRIVACY_NOTICE}</p>
      {free.status !== 'connected' && <InviteCodeForm busy={busy} onRedeem={onRedeem} />}
      {free.status !== 'disconnected' && (
        <div className="connection-actions">
          <SettingsButton disabled={busy} onClick={onDisconnect}>断开</SettingsButton>
        </div>
      )}
      {error && <SettingsNotice error>{error}</SettingsNotice>}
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
  const anyRouted = state.modelPreference ? state.availability?.canRun : TIERS.some(tier => state.routing[tier]);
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
      {state.modelPreference ? (
        <div className="routing-summary">
          <h3>当前指定模型</h3>
          <p className="routing-selected-model">{modelChoiceLabel(state, state.modelPreference)}</p>
        </div>
      ) : <RoutingSummary routing={state.routing} />}
      {state.availability?.mode === 'unavailable' && (
        <p className="error small" role="alert">
          {state.availability.reason?.trim() || '已保存的模型配置当前不可用，请检查或重新连接服务。'}
        </p>
      )}
      {!anyConnected && !anyRouted && state.availability?.mode !== 'unavailable' && (
        <p className="small muted">{EMPTY_CONNECTIONS}</p>
      )}
      {anyConnected && !anyRouted && state.availability?.mode !== 'unavailable' && (
        <p className="small muted">已有已保存服务，但当前没有可用模型档位，请检查连接或模型目录。</p>
      )}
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

function modelChoiceKey(model: ModelPreference): string {
  return JSON.stringify([model.providerId, model.modelId]);
}

function modelChoiceLabel(state: ModelState, model: ModelPreference): string {
  const providerName = state.modelChoices?.find(choice => choice.providerId === model.providerId)?.providerName
    ?? state.connections.find(connection => connection.providerId === model.providerId)?.name;
  return `${model.modelId} · ${providerName ?? model.providerId}`;
}

function DefaultModelPicker({ state, busy, onChange }: {
  state: ModelState;
  busy: boolean;
  onChange: (model: ModelPreference | null) => void;
}) {
  const helpId = useId();
  const choices = state.modelChoices ?? [];
  const saved = state.modelPreference;
  const value = saved ? modelChoiceKey(saved) : AUTO_MODEL_OPTION.value;
  const items: { value: string; label: string; disabled?: boolean }[] = [
    AUTO_MODEL_OPTION,
    ...choices.map(choice => ({ value: modelChoiceKey(choice), label: `${choice.modelId} · ${choice.providerName}` })),
  ];
  if (saved && !items.some(item => item.value === value)) {
    items.push({ value, label: `${modelChoiceLabel(state, saved)} · 不可用`, disabled: true });
  }
  return (
    <SettingsRow
      className="settings-default-model"
      title="默认模型"
      description={saved ? MANUAL_MODEL_NOTE : choices.length ? ROUTING_NOTE : '连接模型服务后即可指定默认模型。'}
      descriptionId={helpId}
    >
      <Select
        items={items}
        value={value}
        disabled={!saved && choices.length === 0}
        readOnly={busy}
        onValueChange={next => {
          if (next === AUTO_MODEL_OPTION.value) {
            onChange(null);
            return;
          }
          const choice = choices.find(item => modelChoiceKey(item) === next);
          if (choice) onChange({ providerId: choice.providerId, modelId: choice.modelId });
        }}
      >
        <SelectTrigger className="settings-button model-preference-trigger" aria-label="默认模型" aria-describedby={helpId}>
          <SelectValue />
          <Icon name="chevron"/>
        </SelectTrigger>
        <SelectContent className="model-preference-options" aria-label="默认模型" align="end" sideOffset={4} />
      </Select>
    </SettingsRow>
  );
}

function ModelSettingsHeading({ title = '模型服务', children }: { title?: string; children?: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const previousTitle = useRef(title);
  useEffect(() => {
    if (previousTitle.current !== title) heading.current?.focus();
    previousTitle.current = title;
  }, [title]);
  return <header className="settings-model-heading">
    <div className="settings-pane-header">
      <h2 ref={heading} id="settings-section-title" tabIndex={-1}>{title}</h2>
      {title === '模型服务' && <p>连接模型服务，或为工作区指定默认模型。</p>}
    </div>
    {children}
  </header>;
}

export function ModelsSettings() {
  return <UsageSettings view="models"/>;
}

export function BudgetSettings() {
  return <UsageSettings view="usage"/>;
}

export function UsageSettings({ view = 'all' }: { view?: 'all' | 'models' | 'usage' }) {
  const { onModelsChanged: onChanged, modelAvailability, modelReturnNotice } = useSettingsHooks();
  const [state, setState] = useState<ModelState>();
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [readRetry, setReadRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<string>();
  const [dailyLimit, setDailyLimit] = useState(100);
  const [taskLimit, setTaskLimit] = useState(12);
  const [maxConcurrent, setMaxConcurrent] = useState(2);
  const [autoSummary, setAutoSummary] = useState(false);
  const [freeError, setFreeError] = useState('');
  const [freeUsage, setFreeUsage] = useState<FreeUsage>();
  const freeConnected = state?.free.available === true && state.free.status === 'connected';
  const budgetDirty = useRef(false);
  const contextDirty = useRef(false);
  const pendingLoginRef = useRef<string | undefined>(undefined);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const mounted = useRef(false);
  const keyVerification = useRef<AbortController | undefined>(undefined);
  const inAction = useRef(false);
  const modelReadGeneration = useRef(0);
  const appliedModelRead = useRef(0);
  const magpieRead = useRef(0);
  function applyModelState(next: ModelState, generation: number) {
    if (generation < appliedModelRead.current) return false;
    appliedModelRead.current = generation;
    setState(next);
    return true;
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      keyVerification.current?.abort();
    };
  }, []);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const poll = () => {
      const generation = ++modelReadGeneration.current;
      return api<ModelState>('/api/models')
        .then(s => {
          if (!active || !applyModelState(s, generation)) return;
          const wasPending = pendingLoginRef.current;
          pendingLoginRef.current = s.login.status === 'pending' ? s.login.providerId : undefined;
          setReadError('');
          if (!budgetDirty.current) {
            setDailyLimit(s.budget.dailyLiveRequests);
            setTaskLimit(s.budget.perTaskRequests);
            setMaxConcurrent(s.maxConcurrentRequests ?? 2);
          }
          if (!contextDirty.current) {
            setAutoSummary(Boolean(s.autoSummary));
          }
          if (wasPending && s.login.status === 'connected' && s.login.providerId === wasPending) {
            onChangedRef.current(true);
          }
        })
        .catch((failure: unknown) => {
          if (active && generation === modelReadGeneration.current) {
            setReadError(failure instanceof ApiError ? failure.message : '读取模型服务失败，请检查宿主连接。');
          }
        });
    };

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
  }, [readRetry]);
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
  async function freeAction(run: () => Promise<ModelState>, connected: boolean) {
    if (inAction.current) return;
    inAction.current = true;
    const generation = ++modelReadGeneration.current;
    setBusy(true);
    setFreeError('');
    try {
      const next = await run();
      if (!mounted.current) return;
      if (!applyModelState(next, generation)) setReadRetry(value => value + 1);
      onChangedRef.current(connected);
    } catch (e) {
      if (mounted.current) setFreeError((e as Error).message);
    } finally {
      inAction.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function action(url: string, body?: unknown, method = 'POST', connected = false) {
    if (inAction.current) return false;
    inAction.current = true;
    const operation = url.endsWith('/api-key') ? new AbortController() : undefined;
    if (operation) keyVerification.current = operation;
    setBusy(true);
    setError('');
    try {
      await api(url, body, method, operation?.signal);
      const generation = ++modelReadGeneration.current;
      const next = await api<ModelState>('/api/models');
      if (!mounted.current || operation?.signal.aborted) return false;
      if (applyModelState(next, generation) && next.login.status === 'pending') {
        pendingLoginRef.current = next.login.providerId;
      }
      onChangedRef.current(connected);
      return true;
    } catch (e) {
      if (mounted.current && !operation?.signal.aborted) setError((e as Error).message);
      return false;
    } finally {
      if (keyVerification.current === operation) keyVerification.current = undefined;
      inAction.current = false;
      if (mounted.current) setBusy(false);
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
  const modelBack = view === 'models' && (catalogOpen || editingProvider) && <Button
    className="settings-back-button"
    onClick={() => {
      keyVerification.current?.abort();
      setCatalogOpen(false);
      setEditingProvider(undefined);
      setSearch('');
      setError('');
    }}
  ><Icon name="back"/>模型服务</Button>;
  const modelHeading = view === 'models' && <ModelSettingsHeading
    key="model-settings-heading"
    title={catalogOpen ? '添加模型服务' : editingProvider ? '管理模型服务' : '模型服务'}
  >
    {state && !catalogOpen && !editingProvider && <SettingsButton
      className="primary"
      onClick={() => { setCatalogOpen(true); setError(''); }}
    ><Icon name="plus"/>添加服务</SettingsButton>}
  </ModelSettingsHeading>;
  const returnBanner = view === 'models' && modelReturnNotice ? (
    <SettingsNotice className="model-return-notice">{modelReturnNotice}</SettingsNotice>
  ) : null;
  if (!state) return <>
    {modelBack}
    {modelHeading}
    {returnBanner}
    {readError ? <div className="settings-group">
      <SettingsNotice error>{readError}</SettingsNotice>
      <SettingsButton className="model-read-retry" onClick={() => {
        document.getElementById('settings-section-title')?.focus();
        setReadError('');
        setReadRetry(value => value + 1);
      }}>重新读取</SettingsButton>
    </div> : <SettingsNotice>{LOADING}</SettingsNotice>}
  </>;
  const pendingProvider = state.login.status === 'pending' ? state.login.providerId : undefined;
  const savedConnections = state.connections.filter(connection =>
    connection.status !== 'disconnected' || connection.providerId === pendingProvider);
  const effectiveAvailability = state.availability ?? modelAvailability;
  const unavailableReason = effectiveAvailability?.mode === 'unavailable'
    ? effectiveAvailability.reason?.trim() || state.catalogError || '已保存的模型配置当前不可用，请检查或重新连接服务。'
    : state.catalogError;
  const connectionDetails = (view === 'all' || (view === 'models' && editingProvider)) && (
    <>
      {view === 'all' && <label className="settings-row settings-search">
        <span className="settings-row-text"><strong>查找模型服务</strong></span>
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} />
      </label>}
      <ul className="connection-list">
        {visible.filter(connection => view === 'all' || connection.providerId === editingProvider)
          .map(connection => connection.providerId === 'magpie' ? (
          <MagpieConnection
            key={connection.providerId}
            connection={connection}
            magpie={state.magpie}
            busy={busy}
            onBusyChanged={pending => {
              if (pending) magpieRead.current = ++modelReadGeneration.current;
              setBusy(pending);
            }}
            onStateChanged={(next, connected) => {
              if (!applyModelState(next, magpieRead.current)) setReadRetry(value => value + 1);
              onChangedRef.current(connected);
            }}
          />
        ) : (
          <ConnectionRow
            key={connection.providerId}
            connection={connection}
            busy={busy}
            login={state.login}
            onLogin={() => void action(`${connectionUrl(connection.providerId)}/login`, { type: 'oauth' })}
            onApiKey={key => action(`${connectionUrl(connection.providerId)}/api-key`, { key, verify: true }, 'POST', true)}
            onDisconnect={() => void action(connectionUrl(connection.providerId), undefined, 'DELETE')}
            onCallback={callbackUrl => action(`${connectionUrl(connection.providerId)}/login/callback`, { callbackUrl })}
            onCancel={() => void action(`${connectionUrl(connection.providerId)}/login/cancel`, {})}
          />
        ))}
      </ul>
      {view === 'models' && error && <SettingsNotice error>{error}</SettingsNotice>}
    </>
  );
  return (
    <>
      {modelBack}
      {modelHeading}
      {returnBanner}
      {view === 'models' && !catalogOpen && !editingProvider && unavailableReason && (
        <SettingsNotice error className="model-availability-error">{unavailableReason}</SettingsNotice>
      )}
      {error && (view !== 'models' || !editingProvider) && <SettingsNotice error>{error}</SettingsNotice>}
      {view === 'models' && <>
        {!catalogOpen && !editingProvider && <section className="settings-group settings-row-group" aria-labelledby="saved-model-services">
          <h3 id="saved-model-services">{savedConnections.length ? `已添加 ${savedConnections.length} 个服务` : '自行配置模型'}</h3>
          <div className="settings-provider-list">
            {savedConnections.map(connection => (
              <SettingsRow
                key={connection.providerId}
                className="settings-provider"
                leading={<span className="settings-provider-mark"><Icon name="chip"/></span>}
                title={connection.name}
                description={<ModelConnectionStatus status={connection.providerId === pendingProvider ? 'pending' : connection.status} />}
              >
                <SettingsButton onClick={() => { setEditingProvider(connection.providerId); setError(''); }}>
                  {connection.providerId === pendingProvider ? '继续连接' : '管理'}
                </SettingsButton>
              </SettingsRow>
            ))}
            {savedConnections.length === 0 && (
              <p className="settings-note">
                {effectiveAvailability?.mode === 'unavailable'
                  ? '当前没有可用的模型服务，可添加新的连接或检查现有配置。'
                  : '尚未添加自己的模型服务。你可以通过上方“添加服务”连接。'}
              </p>
            )}
          </div>
          <DefaultModelPicker
            state={state}
            busy={busy}
            onChange={model => void action('/api/models/preference', { model }, 'PUT')}
          />
        </section>}
        {!catalogOpen && !editingProvider && state.enterprise && <EnterpriseModel
          state={state.enterprise}
          onChanged={connected => { setReadRetry(value => value + 1); onChangedRef.current(connected); }}
        />}
        {catalogOpen && <div className="settings-group">
          <label className="settings-directory-search">
            <Icon name="search"/>
            <input aria-label="查找模型服务" placeholder="查找模型服务" value={search} onChange={e => setSearch(e.target.value)}/>
          </label>
          <div className="settings-provider-list">
            {visible.map(connection => <Button
              className="settings-provider settings-provider-choice"
              key={connection.providerId}
              onClick={() => { setEditingProvider(connection.providerId); setCatalogOpen(false); }}
            >
              <span className="settings-provider-mark"><Icon name="chip"/></span>
              <span className="settings-row-text"><strong>{connection.name}</strong>
                <small>{connection.authTypes.map(auth => auth.name).join(' · ')}</small></span>
              <Icon name="chevron"/>
            </Button>)}
            {!visible.length && <SettingsNotice>没有找到模型服务</SettingsNotice>}
          </div>
        </div>}
      </>}
      {view !== 'models' && <section className="settings-group">
        <h3>今天</h3>
        <div className="settings-card settings-card-padded"><ConnectionsOverview state={state} /></div>
      </section>}
      {connectionDetails && (view === 'all'
        ? <SettingsGroup title="模型服务">{connectionDetails}</SettingsGroup>
        : <div className="settings-card">{connectionDetails}</div>)}
      {view !== 'usage' && state.free.available && (
        <SettingsGroup title="免费模型" padded>
          <FreeModelCard
            free={state.free}
            busy={busy}
            error={freeError}
            onRedeem={code => freeAction(() => redeemFreeModel<ModelState>(code), true)}
            onDisconnect={() => void freeAction(() => disconnectFreeModel<ModelState>(), false)}
          />
          {freeConnected && <FreeUsageRow usage={freeUsage} />}
        </SettingsGroup>
      )}
      {view !== 'models' && <>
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
            <div className="settings-row-control"><button type="submit" className="settings-button" disabled={busy}>保存预算</button></div>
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
      </>}
      {readError && <SettingsNotice error>{readError}</SettingsNotice>}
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
