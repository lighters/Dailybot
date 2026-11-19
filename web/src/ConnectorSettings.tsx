import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LoginView } from '../../src/connectors/framework/login';
import type { ConnectorCatalogEntry } from '../../src/connectors/framework/service';
import { DISCONNECT_PENDING, WECOM_CLI_SETUP_REQUIRED } from '../../src/contracts/domain';
import { ApiError, api } from './api';
import { ConfirmDialog } from './ConfirmDialog';
import { useFocusRescue } from './modal';
import { SettingsButton } from './SettingsButton';
import { SettingsGroup, SettingsNotice, SettingsRow, SettingsStatus } from './SettingsGroup';

const INTRO = '连接后，可以在每个助手的详情里选择它能用哪些内容，例如仓库、群、页面或邮箱文件夹。密钥只保存在这台电脑上，不会发给模型。';
const WRITE_NOTE = '助手要在这些应用里发送或新建内容时，都会先生成确认卡，你确认后才发送。';
const NEEDS_REAUTH = '密钥已失效或权限不足，请重新填写';
/** How often the form reads the QR login's progress from the host. */
const LOGIN_REFRESH_MS = 1000;
const IDLE_LOGIN: LoginView = { state: 'idle', qr: false, qrVersion: 0 };
/** After this many failed reads in a row the form stops asking and says so once. */
const LOGIN_READ_FAILURES = 4;
const LOGIN_READ_FAILED = '读取扫码状态失败；请关闭后重新打开设置查看是否已连接';
const LOGIN_STARTING = '正在准备扫码登录…';
const LOGIN_INSTALLING = '正在下载安装企业微信连接组件…';
const WECOM_SETUP_POINTS = [
  'Dailybot 将下载官方 wecom-cli 并安装到应用数据目录。',
  '安装后自动打开二维码，请用手机扫码确认。',
];
/** For a QR-login connector, the submit button only checks a login made in a terminal. */
const TERMINAL_VERIFY = '已在终端登录，验证';

type LoginRequest = 'starting' | 'installing';
type LoginStart = { fields: Record<string, string>; installOfficialCli?: true };

type ConnectorState = NonNullable<ConnectorCatalogEntry['install']>['status'] | 'pending' | 'disconnected';

export function connectorStatus(entry: ConnectorCatalogEntry): { text: string; state: ConnectorState } {
  if (!entry.install) return { text: '未连接', state: 'disconnected' };
  if (entry.install.disconnectPending) return { text: DISCONNECT_PENDING, state: 'pending' };
  if (entry.install.status === 'needs_reauth') {
    return { text: entry.login ? '授权已失效或权限不足，请重新连接' : NEEDS_REAUTH, state: 'needs_reauth' };
  }
  return { text: `已连接 · ${entry.install.account.name || entry.install.account.login}`, state: 'connected' };
}

function editLabel(entry: ConnectorCatalogEntry): string {
  if (!entry.install) return '连接';
  if (!entry.login) return '重新填写';
  return entry.install.status === 'needs_reauth' ? '重新连接' : '更换账号';
}

const loginRunning = (login: LoginView) => ['installing', 'starting', 'waiting_for_scan', 'verifying'].includes(login.state);

function shanghaiClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** The status line under the QR; empty when no login has run in this form. */
function loginStatus(name: string, login: LoginView): string {
  switch (login.state) {
    case 'installing':
      return LOGIN_INSTALLING;
    case 'starting':
      return '正在启动登录程序，稍等二维码出现…';
    case 'waiting_for_scan': {
      const until = login.expiresAt ? `，${shanghaiClock(login.expiresAt)} 前有效` : '';
      return `请用手机上的${name}扫码，并在手机上确认${until}。`;
    }
    case 'verifying':
      return '已扫码，正在确认登录…';
    case 'done':
      return '已连接';
    case 'cancelled':
      return '已取消扫码登录';
    case 'failed':
      return login.message ?? '登录没有完成，请重新扫码';
    case 'idle':
      return '';
  }
}

type ConnectorSettingsViewProps = {
  connectors: ConnectorCatalogEntry[];
  editing?: string;
  busy: boolean;
  error: string;
  loginError?: string;
  loginRequest?: LoginRequest;
  wecomSetupConfirmation?: { onConfirm: () => void; onCancel: () => void };
  errorConnectorId?: string;
  /** The QR login of the connector being edited. */
  login: LoginView;
  onEdit: (id?: string) => void;
  onInstall: (id: string, fields: Record<string, string>) => void;
  onUninstall: (id: string) => void;
  onLogin: (id: string, fields: Record<string, string>) => void;
  onCancelLogin: (id: string) => void;
};

function LoginProgress({ entry, login }: { entry: ConnectorCatalogEntry; login: LoginView }) {
  const status = loginStatus(entry.name, login);
  return (
    <>
      {login.qr && login.state === 'waiting_for_scan' && (
        <img
          className="connector-login-qr"
          src={`/api/connectors/${entry.id}/login/qr?v=${login.qrVersion}`}
          alt={`${entry.name}登录二维码：用手机上的${entry.name}扫一扫`}
          width={216}
          height={216}
        />
      )}
      <SettingsNotice error={login.state === 'failed'}>{status}</SettingsNotice>
    </>
  );
}

function TokenForm({ entry, busy, loginError, login, loginRequest, onCancel, onSubmit, onLogin, onCancelLogin }: {
  entry: ConnectorCatalogEntry;
  busy: boolean;
  loginError: string;
  login: LoginView;
  loginRequest?: LoginRequest;
  onCancel: () => void;
  onSubmit: (fields: Record<string, string>) => void;
  onLogin: (fields: Record<string, string>) => void;
  onCancelLogin: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  // The buttons swap when a login starts or ends; focus moves to the one that took the removed one's place.
  useFocusRescue(form);
  const ready = entry.fields.every(field => !field.required || values[field.key]?.trim());
  const installing = loginRequest === 'installing' || login.state === 'installing';
  const running = installing || loginRunning(login);
  const paths = entry.login;
  const showingQr = login.state === 'waiting_for_scan' && login.qr;
  useLayoutEffect(() => {
    // Reveal the QR controls before useFocusRescue looks for the replacement button.
    if (showingQr) form.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [showingQr]);
  useLayoutEffect(() => {
    if (loginRequest || loginError || installing) actions.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [loginRequest, loginError, installing]);
  const credentialFields = (
    <>
      {entry.fields.map(field => (
        <label key={field.key}>
          <span>{field.label}</span>
          <input
            type={field.sensitive ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            placeholder={field.placeholder}
            value={values[field.key] ?? ''}
            disabled={running}
            onChange={event => setValues({ ...values, [field.key]: event.target.value })}
          />
        </label>
      ))}
    </>
  );
  return (
    <form
      ref={form}
      className="connector-form"
      aria-label={`${entry.name}连接设置`}
      onSubmit={event => {
        event.preventDefault();
        if (ready && !running && !busy) onSubmit(values);
      }}
    >
      {paths ? (
        <>
          <p className="settings-note">用手机扫码连接。完成后，在助手详情选择它可用的内容。</p>
          {!running && (
            <details className="connector-terminal">
              <summary>高级设置与诊断</summary>
              {credentialFields}
              <small>
                {entry.scopesHint}{' '}
                <a href={entry.tokenUrl} target="_blank" rel="noreferrer">查看安装说明</a>
              </small>
              {paths.terminal && (
                <>
                  <small>
                    在终端运行 <code>{paths.terminal}</code>，扫码确认后点“{TERMINAL_VERIFY}”。
                    登录保存在这条命令里的目录，只属于 Dailybot。
                  </small>
                  <SettingsButton type="submit" busy={busy} disabled={!ready}>
                    {busy ? '正在验证…' : TERMINAL_VERIFY}
                  </SettingsButton>
                </>
              )}
            </details>
          )}
        </>
      ) : (
        <>
          {credentialFields}
          <small>
            {entry.scopesHint}{' '}
            <a href={entry.tokenUrl} target="_blank" rel="noreferrer">去获取密钥</a>
          </small>
        </>
      )}
      {loginRequest && <SettingsNotice>{loginRequest === 'installing' ? LOGIN_INSTALLING : LOGIN_STARTING}</SettingsNotice>}
      {paths && !loginRequest && login.state !== 'idle' && <LoginProgress entry={entry} login={login} />}
      {paths && loginError && <SettingsNotice error>{loginError}</SettingsNotice>}
      <div className="connector-form-actions" ref={actions}>
        {installing ? (
          <SettingsButton key="close-installing" data-focus-fallback="form" onClick={onCancel}>关闭</SettingsButton>
        ) : running ? (
          <SettingsButton
            // Its own element, not the form's 取消 reused: once the login ends focus moves on to 扫码登录.
            key="cancel-login"
            data-focus-fallback="form"
            busy={busy}
            onClick={() => {
              if (!busy) onCancelLogin();
            }}
          >
            取消
          </SettingsButton>
        ) : (
          <>
            <SettingsButton onClick={onCancel}>取消</SettingsButton>
            {paths && (
              <SettingsButton
                className="primary"
                data-focus-fallback="form"
                disabled={!ready}
                // Keep focus until the host responds, so the replacement cancel button can inherit it.
                busy={busy}
                onClick={() => {
                  if (!busy) onLogin(values);
                }}
              >
                扫码登录
              </SettingsButton>
            )}
            {!paths && (
              <SettingsButton type="submit" className="primary" busy={busy} disabled={!ready}>
                {busy ? '正在验证…' : '验证并连接'}
              </SettingsButton>
            )}
          </>
        )}
      </div>
    </form>
  );
}

export function ConnectorSettingsView(props: ConnectorSettingsViewProps) {
  const {
    connectors, editing, busy, error, login, loginError = '', loginRequest, wecomSetupConfirmation,
    onEdit, onInstall, onUninstall, onLogin, onCancelLogin,
  } = props;
  const section = useRef<HTMLDivElement>(null);
  const opened = useRef(editing);
  // A save can close the form before the refreshed catalog enables its row button.
  useEffect(() => {
    const previous = opened.current;
    if (!editing && busy) return;
    opened.current = editing;
    if (!previous || previous === editing || editing) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    section.current?.querySelector<HTMLElement>(`[data-connector-edit="${previous}"]`)?.focus();
  }, [editing, busy]);
  const inlineError = error && connectors.some(entry => entry.id === props.errorConnectorId);
  return (
    <div className="app-connections" ref={section}>
      <SettingsGroup title="工作应用" description={INTRO} footer={<p className="settings-note">{WRITE_NOTE}</p>}>
        {connectors.map(entry => {
          const status = connectorStatus(entry);
          const expanded = editing === entry.id;
          return (
            <div className="connector-row" key={entry.id}>
              <SettingsRow title={entry.name} description={<SettingsStatus state={status.state}>{status.text}</SettingsStatus>}>
                {!expanded && (
                  <>
                    {entry.install && <SettingsButton disabled={busy} onClick={() => onUninstall(entry.id)}>断开</SettingsButton>}
                    <SettingsButton
                      data-connector-edit={entry.id}
                      disabled={busy}
                      onClick={() => onEdit(entry.id)}
                    >
                      {editLabel(entry)}
                    </SettingsButton>
                  </>
                )}
              </SettingsRow>
              {expanded && (
                <TokenForm
                  entry={entry}
                  busy={busy}
                  loginError={loginError}
                  login={login}
                  loginRequest={loginRequest}
                  onCancel={() => onEdit(undefined)}
                  onSubmit={fields => onInstall(entry.id, fields)}
                  onLogin={fields => onLogin(entry.id, fields)}
                  onCancelLogin={() => onCancelLogin(entry.id)}
                />
              )}
              {inlineError && entry.id === props.errorConnectorId && (
                <SettingsNotice error>
                  {expanded ? error.replace(/请在设置 → 连接里重新填写$/u, '请重新填写后验证') : error}
                </SettingsNotice>
              )}
            </div>
          );
        })}
        {error && !inlineError && <SettingsNotice error>{error}</SettingsNotice>}
      </SettingsGroup>
      {wecomSetupConfirmation && (
        <ConfirmDialog
          title="安装企业微信连接组件？"
          points={WECOM_SETUP_POINTS}
          confirmLabel="安装并继续"
          busyLabel={LOGIN_INSTALLING}
          busy={false}
          primaryAction
          {...wecomSetupConfirmation}
        />
      )}
    </div>
  );
}

/**
 * Settings → 连接. Tokens are typed here and sent once to the host; they never come back. A QR login runs on the
 * host; this form only starts, watches and explicitly cancels it. Navigation leaves the host session running.
 */
export function ConnectorSettings() {
  const [connectors, setConnectors] = useState<ConnectorCatalogEntry[]>([]);
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; connectorId?: string }>();
  const [loginError, setLoginError] = useState('');
  const [login, setLogin] = useState<{ id: string; view: LoginView }>();
  const [loginRequest, setLoginRequest] = useState<LoginRequest>();
  const [wecomSetupFields, setWecomSetupFields] = useState<Record<string, string>>();
  const formVersion = useRef(0);
  useEffect(() => () => { formVersion.current += 1; }, []);
  const refresh = useCallback(async () => {
    try {
      setConnectors((await api<{ connectors: ConnectorCatalogEntry[] }>('/api/connectors')).connectors);
    } catch (e) {
      setError({ message: `读取连接状态失败：${(e as Error).message}` });
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const running = login && loginRunning(login.view) ? login.id : undefined;
  useEffect(() => {
    if (!running) return;
    let disposed = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    // Each failed read doubles the wait; after a few in a row the form stops asking and says so once.
    const read = () => {
      api<LoginView>(`/api/connectors/${running}/login`).then(view => {
        if (disposed) return;
        failures = 0;
        setLogin({ id: running, view });
        if (view.state === 'done') {
          setEditing(undefined);
          void refresh();
        } else if (loginRunning(view)) timer = setTimeout(read, LOGIN_REFRESH_MS);
      }, () => {
        if (disposed) return;
        failures += 1;
        if (failures >= LOGIN_READ_FAILURES) setLoginError(LOGIN_READ_FAILED);
        else timer = setTimeout(read, LOGIN_REFRESH_MS * 2 ** failures);
      });
    };
    timer = setTimeout(read, LOGIN_REFRESH_MS);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [running, refresh]);
  const qrEditing = connectors.some(entry => entry.id === editing && entry.login) ? editing : undefined;
  useEffect(() => {
    if (!qrEditing) return;
    let disposed = false;
    setBusy(true);
    void api<LoginView>(`/api/connectors/${qrEditing}/login`).then(view => {
      if (disposed) return;
      setLogin({ id: qrEditing, view });
      if (view.state === 'done') void refresh();
    }, (e: Error) => {
      if (!disposed) setLoginError(`读取登录状态失败：${e.message}`);
    }).finally(() => {
      if (!disposed) setBusy(false);
    });
    return () => { disposed = true; };
  }, [qrEditing, refresh]);

  // The form closes only after the host accepted the token, so a rejected token stays editable.
  async function run(id: string, action: () => Promise<unknown>, done?: () => void) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      done?.();
      await refresh();
    } catch (e) {
      setError({ message: (e as Error).message, connectorId: id });
    } finally {
      setBusy(false);
    }
  }

  async function changeLogin(id: string, start?: LoginStart) {
    const version = formVersion.current;
    const url = `/api/connectors/${id}/login`;
    setBusy(true);
    setLoginRequest(start?.installOfficialCli ? 'installing' : start ? 'starting' : undefined);
    setLoginError('');
    if (start) setLogin(undefined);
    setError(undefined);
    try {
      const view = start ? await api<LoginView>(url, start) : await api<LoginView>(url, undefined, 'DELETE');
      if (formVersion.current === version) setLogin({ id, view });
    } catch (e) {
      if (formVersion.current !== version) return;
      if (id === 'wecom' && start && !start.installOfficialCli && e instanceof ApiError && e.code === WECOM_CLI_SETUP_REQUIRED) {
        setWecomSetupFields(start.fields);
      } else {
        setLoginError(e instanceof Error ? e.message : '扫码登录失败，请重试');
      }
    } finally {
      if (formVersion.current === version) {
        setBusy(false);
        setLoginRequest(undefined);
      }
    }
  }

  return (
    <ConnectorSettingsView
      connectors={connectors}
      editing={editing}
      busy={busy}
      error={error?.message ?? ''}
      errorConnectorId={error?.connectorId}
      loginError={loginError}
      login={login && login.id === editing ? login.view : IDLE_LOGIN}
      loginRequest={loginRequest}
      wecomSetupConfirmation={wecomSetupFields && {
        onCancel: () => setWecomSetupFields(undefined),
        onConfirm: () => {
          setWecomSetupFields(undefined);
          void changeLogin('wecom', { fields: wecomSetupFields, installOfficialCli: true });
        },
      }}
      onEdit={id => {
        formVersion.current += 1;
        setError(undefined);
        setLoginError('');
        setBusy(false);
        setEditing(id);
        setLogin(undefined);
        setLoginRequest(undefined);
        setWecomSetupFields(undefined);
      }}
      onInstall={(id, fields) => void run(id, () => api(`/api/connectors/${id}/install`, { fields }), () => setEditing(undefined))}
      onUninstall={id => void run(id, () => api(`/api/connectors/${id}`, undefined, 'DELETE'))}
      onLogin={(id, fields) => void changeLogin(id, { fields })}
      onCancelLogin={id => void changeLogin(id)}
    />
  );
}
