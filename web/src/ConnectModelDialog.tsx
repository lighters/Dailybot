import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { type FreeModelStatus } from './api';
import { eventsTouch, subscribeProductEvents } from './events';
import { useModal } from './modal';
import { MagpieConnection } from './MagpieConnection';
import {
  ConnectionRow,
  FreeModelCard,
  type ConnectionInfo,
  type LoginInfo,
  type ModelState,
} from './ModelPanel';

export const TESTING_HELPER_TEXT = '发一条很小的测试请求，不计入今日预算';
export const CONNECT_TOAST_MS = 4000;

const DIALOG_TITLE = '连接一个模型';
const LEAD_COPY_DEFAULT = '选一家，粘贴 API Key。连接后，Daily 的回复就来自真实模型。Key 只存在这台 Mac 上。';
const LEAD_COPY_RESEND = '选一家，粘贴 API Key。连接后 Daily 会用真实模型重新回答你刚才的消息。Key 只存在这台 Mac 上。';
const LOADING_CONNECTIONS = '正在读取模型服务…';
const VERIFY_QUOTA_ERROR_COPY = 'Key 可用，但账户余额不足。充值后再试。';
export const VERIFY_OTHER_ERROR_COPY = '{服务名} 没有通过测试，稍后再试。Key 没有保存。';

type RecommendedSpec = {
  providerId: string;
  name: string;
  mark: string;
  badge?: string;
  subtitle: string;
  domain: string;
  placeholder: string;
};

export const RECOMMENDED_PROVIDERS: readonly RecommendedSpec[] = [
  {
    providerId: 'deepseek',
    name: 'DeepSeek',
    mark: 'D',
    badge: '推荐',
    subtitle: '便宜、中文好，日常任务首选',
    domain: 'platform.deepseek.com',
    placeholder: '粘贴 DeepSeek 的 API Key（sk- 开头）',
  },
  {
    providerId: 'moonshotai-cn',
    name: 'Kimi',
    mark: 'K',
    subtitle: '长文档、资料整理强',
    domain: 'platform.moonshot.cn',
    placeholder: '粘贴 Kimi 的 API Key',
  },
];

type VerifyKind = 'auth' | 'network' | 'quota' | 'other';
export type VerifyFailureBody = {
  error?: unknown;
  kind?: unknown;
  status?: unknown;
};
const OAUTH_POLL_MS = 2000;
const OAUTH_TIMEOUT_MS = 5 * 60_000;
const OAUTH_EXPIRED = '这次授权已过期，请重新登录。';
const MODEL_REQUEST_ERROR = '模型服务操作未完成，请检查网络后重试。';
const LOAD_ERROR = '暂时无法读取模型服务，请重试。';
const FREE_SERVICE_NAME = 'Dailybot 免费模型';

type ConnectionAttempt = {
  controller: AbortController;
  providerId?: string;
  serviceName?: string;
  oauthDeadline?: number;
  pollTimer?: ReturnType<typeof setTimeout>;
  expiryTimer?: ReturnType<typeof setTimeout>;
};

async function modelRequest<T>(url: string, signal: AbortSignal, body?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined && method !== 'DELETE' ? 'GET' : method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error(MODEL_REQUEST_ERROR);
  return response.json() as Promise<T>;
}

type VerifyOutcome = { ok: true; state: ModelState } | { ok: false; failure: VerifyFailureBody | null };

export function connectToastText(serviceName: string, resendTaskId?: string): string {
  if (resendTaskId) {
    return `✓ 已连接 ${serviceName}，正在用真实模型重新回答你刚才的消息`;
  }
  return `✓ 已连接 ${serviceName}`;
}

export function formatVerifyError(
  serviceName: string,
  domain: string,
  failureOrStatus?: VerifyFailureBody | VerifyKind | string | number | null,
  statusOrKind?: VerifyKind | string | number,
): string {
  let kind: unknown;
  let rawStatus: unknown;
  if (typeof failureOrStatus === 'object' && failureOrStatus !== null) {
    kind = failureOrStatus.kind;
    rawStatus = failureOrStatus.status;
  } else if (typeof failureOrStatus === 'string') {
    kind = failureOrStatus;
    rawStatus = statusOrKind;
  } else {
    kind = statusOrKind;
    rawStatus = failureOrStatus;
  }
  const status =
    typeof rawStatus === 'number' && Number.isFinite(rawStatus) && rawStatus > 0
      ? rawStatus
      : undefined;
  if (kind === 'quota') {
    return VERIFY_QUOTA_ERROR_COPY;
  }
  if (kind === 'network') {
    return `连不上 ${serviceName}，检查网络后重试。Key 没有保存。`;
  }
  if (kind === 'auth') {
    const codePart = status !== undefined ? `（${status}）` : '';
    return `${serviceName} 拒绝了这个 Key${codePart}。检查是否复制完整，或到 ${domain} → API Keys 重新生成。Key 没有保存。`;
  }
  return VERIFY_OTHER_ERROR_COPY.replace('{服务名}', serviceName);
}

export function maskApiKeyPreview(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 8) return '';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

async function verifyAndSaveApiKey(
  providerId: string,
  key: string,
  signal: AbortSignal,
): Promise<VerifyOutcome> {
  try {
    const res = await fetch(`/api/models/connections/${providerId}/api-key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, verify: true }),
      signal,
    });
    if (res.ok) return { ok: true, state: await res.json() as ModelState };
    const body = (await res.json().catch(() => null)) as VerifyFailureBody | null;
    return { ok: false, failure: body };
  } catch {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return { ok: false, failure: { kind: 'network' } };
  }
}

type InitialDialogConnection = {
  providerId: string;
  name?: string;
  label?: string;
  authTypes?: ConnectionInfo['authTypes'];
  status?: ConnectionInfo['status'];
  connectedType?: ConnectionInfo['connectedType'];
};

export type ConnectModelDialogInitialState = {
  connections: InitialDialogConnection[];
  free: FreeModelStatus;
  login?: LoginInfo;
  logins?: unknown[];
  magpie?: ModelState['magpie'];
};

function normalizeConnections(list: InitialDialogConnection[]): ConnectionInfo[] {
  return list.map(item => ({
    providerId: item.providerId,
    name: item.name ?? item.label ?? item.providerId,
    authTypes: item.authTypes ?? [{ type: 'api_key', name: 'API Key', subscription: false }],
    status: item.status ?? 'disconnected',
    connectedType: item.connectedType,
  }));
}

export function ConnectModelDialog(props: {
  resendTaskId?: string;
  initialState?: ConnectModelDialogInitialState;
  onClose: () => void;
  onConnected: (serviceName: string, resendTaskId?: string) => void;
}) {
  const [connections, setConnections] = useState<ConnectionInfo[]>(() =>
    props.initialState ? normalizeConnections(props.initialState.connections) : [],
  );
  const [free, setFree] = useState<FreeModelStatus>(
    () => props.initialState?.free ?? { available: false, status: 'disconnected' },
  );
  const [login, setLogin] = useState<LoginInfo>(
    () => props.initialState?.login ?? { status: 'idle' },
  );
  const [magpie, setMagpie] = useState<ModelState['magpie']>(props.initialState?.magpie);
  const [loaded, setLoaded] = useState(Boolean(props.initialState));
  const [loadError, setLoadError] = useState('');
  const [selectedId, setSelectedId] = useState<string>('deepseek');
  const [hasKey, setHasKey] = useState(false);
  const [maskedPreview, setMaskedPreview] = useState('');
  const [testing, setTesting] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState('');
  const [listBusy, setListBusy] = useState(false);
  const [freeExpanded, setFreeExpanded] = useState(false);
  const [freeError, setFreeError] = useState('');

  // Keep the password out of React state and DOM attributes; clear it when its form leaves the page.
  const rawKeyRef = useRef('');
  const inputRef = useRef<HTMLInputElement>(null);
  const attemptRef = useRef<ConnectionAttempt | null>(null);
  const busyRef = useRef(false);
  const closedRef = useRef(false);
  const connectedRef = useRef(false);
  const refreshRef = useRef<AbortController | null>(null);
  const revisionRef = useRef(0);

  const clearKey = () => {
    rawKeyRef.current = '';
    if (inputRef.current) inputRef.current.value = '';
    setHasKey(false);
    setMaskedPreview('');
    setVerifyError('');
  };

  const cancelInFlight = () => {
    const attempt = attemptRef.current;
    if (attempt) {
      attempt.controller.abort();
      clearTimeout(attempt.pollTimer);
      clearTimeout(attempt.expiryTimer);
      attemptRef.current = null;
    }
    refreshRef.current?.abort();
    refreshRef.current = null;
    revisionRef.current++;
  };

  const currentAttempt = (attempt: ConnectionAttempt) =>
    !closedRef.current && !connectedRef.current && attemptRef.current === attempt && !attempt.controller.signal.aborted;

  const handleClose = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    cancelInFlight();
    rawKeyRef.current = '';
    if (inputRef.current) inputRef.current.value = '';
    props.onClose();
  };

  const modalRef = useModal<HTMLDivElement>(handleClose, { wrapTab: true });

  const applyState = (state: ModelState, attempt?: ConnectionAttempt) => {
    if (closedRef.current || connectedRef.current || (attempt && !currentAttempt(attempt))) return false;
    setConnections(state.connections);
    setMagpie(state.magpie);
    setFree(state.free);
    setLogin(state.login);
    setLoaded(true);
    setLoadError('');
    const connected = attempt?.providerId === 'dailybot-free'
      ? state.free.available && state.free.status === 'connected'
      : state.connections.some(connection => connection.providerId === attempt?.providerId && connection.status === 'connected');
    if (!attempt?.serviceName || !connected) return false;
    connectedRef.current = true;
    busyRef.current = false;
    setTesting(false);
    setListBusy(false);
    clearKey();
    cancelInFlight();
    props.onConnected(attempt.serviceName, props.resendTaskId);
    return true;
  };

  const expireOAuth = (attempt: ConnectionAttempt) => {
    if (!currentAttempt(attempt)) return;
    cancelInFlight();
    busyRef.current = false;
    setListBusy(false);
    setLogin({ status: 'failed', providerId: attempt.providerId, message: OAUTH_EXPIRED });
    setLoadError('');
  };

  const acceptAttemptState = (state: ModelState, attempt: ConnectionAttempt) => {
    if (attempt.oauthDeadline !== undefined && Date.now() >= attempt.oauthDeadline) {
      expireOAuth(attempt);
      return false;
    }
    return applyState(state, attempt);
  };

  const pollOAuth = (attempt: ConnectionAttempt) => {
    const poll = async () => {
      if (!currentAttempt(attempt)) return;
      if (Date.now() >= (attempt.oauthDeadline ?? 0)) {
        expireOAuth(attempt);
        return;
      }
      try {
        const state = await modelRequest<ModelState>('/api/models', attempt.controller.signal);
        if (!currentAttempt(attempt)) return;
        if (acceptAttemptState(state, attempt)) return;
        if (!currentAttempt(attempt)) return;
        if (state.login.providerId !== attempt.providerId || state.login.status !== 'pending') {
          cancelInFlight();
          return;
        }
      } catch {
        if (!currentAttempt(attempt)) return;
        setLoadError(LOAD_ERROR);
      }
      attempt.pollTimer = setTimeout(() => void poll(), OAUTH_POLL_MS);
    };
    attempt.pollTimer = setTimeout(() => void poll(), OAUTH_POLL_MS);
  };

  const beginAttempt = (providerId?: string, serviceName?: string, oauth = false) => {
    if (closedRef.current || connectedRef.current || busyRef.current) return null;
    const previous = attemptRef.current;
    const previousDeadline = previous?.providerId === providerId ? previous?.oauthDeadline : undefined;
    cancelInFlight();
    const attempt: ConnectionAttempt = { controller: new AbortController(), providerId, serviceName };
    attemptRef.current = attempt;
    busyRef.current = true;
    if (oauth) {
      attempt.oauthDeadline = previousDeadline ?? Date.now() + OAUTH_TIMEOUT_MS;
      attempt.expiryTimer = setTimeout(() => expireOAuth(attempt), Math.max(0, attempt.oauthDeadline - Date.now()));
    }
    return attempt;
  };

  const finishBusy = (attempt: ConnectionAttempt) => {
    // An older request must never unlock a newer action.
    if (attemptRef.current !== attempt) return;
    busyRef.current = false;
    setTesting(false);
    setListBusy(false);
  };

  useEffect(() => {
    closedRef.current = false;
    const resumePendingLogin = (state: Pick<ConnectModelDialogInitialState, 'login' | 'connections'>) => {
      if (state.login?.status !== 'pending') return;
      const connection = state.connections.find(item => item.providerId === state.login?.providerId);
      if (!connection) return;
      const serviceName = connection.name ?? connection.label ?? connection.providerId;
      const attempt = beginAttempt(connection.providerId, serviceName, true);
      if (!attempt) return;
      setShowAll(true);
      finishBusy(attempt);
      pollOAuth(attempt);
    };
    const refresh = async (resumePending = false) => {
      if (closedRef.current || connectedRef.current || busyRef.current) return;
      // OAuth owns refreshes so settings events cannot race its bounded polling.
      if (attemptRef.current?.oauthDeadline !== undefined) return;
      refreshRef.current?.abort();
      const controller = new AbortController();
      refreshRef.current = controller;
      const revision = revisionRef.current;
      try {
        const state = await modelRequest<ModelState>('/api/models', controller.signal);
        if (controller.signal.aborted || revision !== revisionRef.current) return;
        applyState(state);
        if (resumePending) resumePendingLogin(state);
      } catch {
        if (!closedRef.current && !controller.signal.aborted && revision === revisionRef.current) setLoadError(LOAD_ERROR);
      }
    };
    if (props.initialState) resumePendingLogin(props.initialState);
    else void refresh(true);
    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (eventsTouch(events, { types: ['settings.updated'] })) void refresh();
      },
      onReset() { void refresh(); },
      onConnection() {},
    });
    return () => {
      closedRef.current = true;
      cancelInFlight();
      rawKeyRef.current = '';
      unsubscribe();
    };
  }, [props.initialState]);

  const providerIds = new Set(connections.map(c => c.providerId));
  const recommended = RECOMMENDED_PROVIDERS.filter(spec => providerIds.has(spec.providerId));
  const activeSpec =
    recommended.find(spec => spec.providerId === selectedId) ?? recommended[0];
  const busy = testing || listBusy;

  useEffect(() => {
    if (activeSpec && activeSpec.providerId !== selectedId) {
      rawKeyRef.current = '';
      if (inputRef.current) inputRef.current.value = '';
      setHasKey(false);
      setMaskedPreview('');
      setVerifyError('');
      setSelectedId(activeSpec.providerId);
    }
  }, [activeSpec, selectedId]);

  useEffect(() => {
    if (!showAll && loaded && activeSpec && !busy) inputRef.current?.focus();
  }, [showAll, loaded, activeSpec?.providerId]);

  const changePage = (all: boolean) => {
    if (busyRef.current || closedRef.current || connectedRef.current) return;
    cancelInFlight();
    clearKey();
    setLogin({ status: 'idle' });
    setLoadError('');
    setShowAll(all);
    setSearch('');
  };

  const selectCard = (providerId: string) => {
    if (busyRef.current || closedRef.current || connectedRef.current || providerId === activeSpec?.providerId) return;
    cancelInFlight();
    clearKey();
    setSelectedId(providerId);
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || busy || recommended.length <= 1 || event.nativeEvent.isComposing) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const currentIndex = recommended.findIndex(s => s.providerId === activeSpec?.providerId);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex = (currentIndex + delta + recommended.length) % recommended.length;
    const nextSpec = recommended[nextIndex];
    if (nextSpec) selectCard(nextSpec.providerId);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeSpec) return;
    const key = rawKeyRef.current.trim();
    if (!key) return;
    const attempt = beginAttempt(activeSpec.providerId, activeSpec.name);
    if (!attempt) return;
    setTesting(true);
    setVerifyError('');
    try {
      const outcome = await verifyAndSaveApiKey(activeSpec.providerId, key, attempt.controller.signal);
      if (!currentAttempt(attempt)) return;
      if (outcome.ok && acceptAttemptState(outcome.state, attempt)) return;
      setVerifyError(formatVerifyError(activeSpec.name, activeSpec.domain, outcome.ok ? null : outcome.failure));
      window.requestAnimationFrame(() => {
        if (!currentAttempt(attempt)) return;
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } catch {
      if (currentAttempt(attempt)) setVerifyError(formatVerifyError(activeSpec.name, activeSpec.domain, 'network'));
    } finally {
      finishBusy(attempt);
    }
  };

  async function listAction(connection: ConnectionInfo, suffix: string, body?: unknown, method = 'POST') {
    const connecting = suffix === '/login' || suffix === '/login/callback';
    const previous = attemptRef.current;
    if (suffix === '/login/cancel' && previous?.providerId === connection.providerId && previous.oauthDeadline !== undefined) {
      cancelInFlight();
      busyRef.current = false;
    }
    const attempt = beginAttempt(connection.providerId, connecting ? connection.name : undefined, connecting);
    if (!attempt) return false;
    setListBusy(true);
    setLoadError('');
    try {
      await modelRequest<unknown>(`${connectionUrl(connection.providerId)}${suffix}`, attempt.controller.signal, body, method);
      if (!currentAttempt(attempt)) return false;
      const state = await modelRequest<ModelState>('/api/models', attempt.controller.signal);
      if (!currentAttempt(attempt)) return false;
      if (acceptAttemptState(state, attempt)) return true;
      const pending = state.login.status === 'pending' && state.login.providerId === connection.providerId;
      if (currentAttempt(attempt) && connecting && pending) {
        pollOAuth(attempt);
      } else if (currentAttempt(attempt)) {
        clearTimeout(attempt.expiryTimer);
        attempt.oauthDeadline = undefined;
        attempt.serviceName = undefined;
      }
      return true;
    } catch {
      if (currentAttempt(attempt)) {
        setLoadError(MODEL_REQUEST_ERROR);
        if (connecting) pollOAuth(attempt);
      }
      return false;
    } finally {
      finishBusy(attempt);
    }
  }

  async function listApiKeyAction(connection: ConnectionInfo, key: string) {
    const trimmed = key.trim();
    if (!trimmed) return false;
    const attempt = beginAttempt(connection.providerId, connection.name);
    if (!attempt) return false;
    setListBusy(true);
    setLoadError('');
    try {
      const outcome = await verifyAndSaveApiKey(connection.providerId, trimmed, attempt.controller.signal);
      if (!currentAttempt(attempt)) return false;
      if (outcome.ok && acceptAttemptState(outcome.state, attempt)) return true;
      setLoadError(formatVerifyError(connection.name, connection.providerId, outcome.ok ? null : outcome.failure));
      return false;
    } catch {
      if (currentAttempt(attempt)) setLoadError(formatVerifyError(connection.name, connection.providerId, 'network'));
      return false;
    } finally {
      finishBusy(attempt);
    }
  }

  async function freeAction(code?: string) {
    const attempt = beginAttempt('dailybot-free', code === undefined ? undefined : FREE_SERVICE_NAME);
    if (!attempt) return;
    setListBusy(true);
    setFreeError('');
    try {
      const state = await modelRequest<ModelState>(
        code === undefined ? '/api/models/free' : '/api/models/free/redeem',
        attempt.controller.signal,
        code === undefined ? undefined : { code },
        code === undefined ? 'DELETE' : 'POST',
      );
      if (!currentAttempt(attempt)) return;
      if (!acceptAttemptState(state, attempt) && code !== undefined) setFreeError(MODEL_REQUEST_ERROR);
    } catch {
      if (currentAttempt(attempt)) setFreeError(MODEL_REQUEST_ERROR);
    } finally {
      finishBusy(attempt);
    }
  }

  const moreCount = Math.max(0, connections.length - recommended.length);
  const query = search.trim().toLowerCase();
  const visibleConnections = connections.filter(
    c => !query || c.name.toLowerCase().includes(query) || c.providerId.toLowerCase().includes(query),
  );
  const connectionUrl = (providerId: string) => `/api/models/connections/${providerId}`;

  return (
    <div className="modal-backdrop connect-model-backdrop" onClick={handleClose}>
      <div
        ref={modalRef}
        className="modal connect-model-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-model-title"
        tabIndex={-1}
        onClick={e => e.stopPropagation()}
      >
        <div className="connect-model-header">
          <h2 id="connect-model-title">{DIALOG_TITLE}</h2>
          <button
            type="button"
            className="connect-model-close"
            aria-label="关闭"
            onClick={handleClose}
          >
            ✕
          </button>
        </div>
        <p className="connect-model-lead">
          {showAll && search.trim().toLowerCase() === 'magpie'
            ? 'Magpie 只检查服务与目录；连接后请主动发送消息，不会自动重新回答之前的模拟消息。'
            : props.resendTaskId ? LEAD_COPY_RESEND : LEAD_COPY_DEFAULT}
        </p>

        {!loaded && !loadError && <p className="settings-note">{LOADING_CONNECTIONS}</p>}
        {loadError && <p className="error small" role="alert">{loadError}</p>}

        {loaded && !showAll && (
          <>
            {free.available && (
              <div className="connect-free-block">
                {!freeExpanded ? (
                  <button
                    type="button"
                    className="connect-more-row connect-free-trigger"
                    disabled={busy}
                    onClick={() => setFreeExpanded(true)}
                  >
                    <span>使用 Dailybot 免费模型 · 输入邀请码</span>
                    <span aria-hidden="true">›</span>
                  </button>
                ) : (
                  <div className="settings-card settings-card-padded">
                    <FreeModelCard
                      free={free}
                      busy={busy}
                      error={freeError}
                      onRedeem={code => freeAction(code)}
                      onDisconnect={() => void freeAction()}
                    />
                  </div>
                )}
              </div>
            )}

            <div className="connect-provider-list" role="radiogroup" aria-label="推荐模型服务">
              {recommended.map(spec => {
                const selected = activeSpec?.providerId === spec.providerId;
                return (
                  <div
                    key={spec.providerId}
                    className={`connect-provider-card${selected ? ' selected' : ''}`}
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectCard(spec.providerId)}
                    onKeyDown={handleCardKeyDown}
                  >
                    <div className="connect-provider-top">
                      <span className="connect-provider-mark" aria-hidden="true">
                        {spec.mark}
                      </span>
                      <div className="connect-provider-meta">
                        <div className="connect-provider-title">
                          <strong>{spec.name}</strong>
                          {spec.badge && <span className="connect-provider-badge">{spec.badge}</span>}
                        </div>
                        <div className="connect-provider-sub">{spec.subtitle}</div>
                      </div>
                      <span
                        className={`connect-provider-radio${selected ? ' checked' : ''}`}
                        aria-hidden="true"
                      />
                    </div>

                    {selected && (
                      <form
                        className="connect-provider-body"
                        onClick={e => e.stopPropagation()}
                        onSubmit={e => void handleSubmit(e)}
                      >
                        <div className="connect-key-row">
                          <input
                            ref={inputRef}
                            type="password"
                            autoComplete="off"
                            data-autofocus=""
                            readOnly={busy}
                            aria-label={`${spec.name} API Key`}
                            placeholder={spec.placeholder}
                            onChange={e => {
                              const val = e.target.value;
                              rawKeyRef.current = val;
                              setHasKey(val.trim().length > 0);
                              setMaskedPreview(maskApiKeyPreview(val));
                              if (verifyError) setVerifyError('');
                            }}
                            onPaste={e => {
                              const pasted = e.clipboardData.getData('text');
                              if (pasted) {
                                setMaskedPreview(maskApiKeyPreview(pasted));
                              }
                            }}
                          />
                          <button
                            type="submit"
                            className="connect-submit-btn"
                            disabled={busy || !hasKey}
                          >
                            {testing && <span className="connect-spinner" aria-hidden="true" />}
                            {testing ? '正在测试…' : '连接并测试'}
                          </button>
                        </div>

                        {maskedPreview && !testing && (
                          <div className="connect-key-preview" aria-live="polite">
                            {`已填写 Key：${maskedPreview}`}
                          </div>
                        )}

                        {testing && (
                          <div className="connect-key-help" role="status">
                            {TESTING_HELPER_TEXT}
                          </div>
                        )}

                        {!testing && !verifyError && (
                          <div className="connect-key-help">
                            <span>还没有 Key？</span>
                            <a
                              href={`https://${spec.domain}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {`去 ${spec.domain} 获取 ↗`}
                            </a>
                            <span>约 2 分钟</span>
                          </div>
                        )}

                        {!testing && verifyError && (
                          <div className="connect-error-box" role="alert">
                            {verifyError}
                          </div>
                        )}
                      </form>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              className="connect-more-row"
              disabled={busy}
              onClick={() => changePage(true)}
            >
              <span>{`更多服务（${moreCount}）· 支持 OpenRouter、Google、Groq 等`}</span>
              <span aria-hidden="true">›</span>
            </button>
          </>
        )}

        {loaded && showAll && (
          <div className="connect-all-services">
            <div className="connect-all-toolbar">
              <button
                type="button"
                className="connect-back-btn"
                disabled={busy}
                onClick={() => changePage(false)}
              >
                ‹ 推荐
              </button>
              <input
                type="search"
                className="connect-all-search"
                aria-label="查找模型服务"
                placeholder="查找模型服务…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
            <ul className="connection-list connect-full-list">
              {visibleConnections.map(connection => connection.providerId === 'magpie' ? (
                <MagpieConnection
                  key={connection.providerId}
                  connection={connection}
                  magpie={magpie}
                  busy={busy}
                  onBusyChanged={setListBusy}
                  onStateChanged={state => { applyState(state); }}
                />
              ) : (
                <ConnectionRow
                  key={connection.providerId}
                  connection={connection}
                  busy={busy}
                  login={login}
                  onLogin={() =>
                    void listAction(connection, '/login', {
                      type: 'oauth',
                    })
                  }
                  onApiKey={key => listApiKeyAction(connection, key)}
                  onDisconnect={() =>
                    void listAction(connection, '', undefined, 'DELETE')
                  }
                  onCallback={callbackUrl =>
                    listAction(connection, '/login/callback', {
                      callbackUrl,
                    })
                  }
                  onCancel={() =>
                    void listAction(connection, '/login/cancel', {})
                  }
                />
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
