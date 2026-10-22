import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoginView } from '../../src/connectors/framework/login';
import type { ConnectorCatalogEntry } from '../../src/connectors/framework/service';
import { api } from './api';
import { useFocusRescue } from './modal';
import { SearchSettings } from './SearchSettings';

const INTRO = '连接后，可以在每个助手的详情里选择它能用哪些内容，例如仓库、群、页面或邮箱文件夹。密钥只保存在这台电脑上，不会发给模型。';
const WRITE_NOTE = '助手要在这些应用里发送或新建内容时，都会先生成确认卡，你确认后才发送。';
const NEEDS_REAUTH = '密钥已失效或权限不足，请重新填写';
/** How often the form reads the QR login's progress from the host. */
const LOGIN_REFRESH_MS = 1000;
const IDLE_LOGIN: LoginView = { state: 'idle', qr: false, qrVersion: 0 };

export function connectorStatus(entry: ConnectorCatalogEntry): { text: string; warn: boolean } {
  if (!entry.install) return { text: '未连接', warn: false };
  if (entry.install.status === 'needs_reauth') return { text: NEEDS_REAUTH, warn: true };
  return { text: `已连接 · ${entry.install.account.login}`, warn: false };
}

const loginRunning = (login: LoginView) => ['starting', 'waiting_for_scan', 'verifying'].includes(login.state);

function shanghaiClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** The status line under the QR; empty when no login has run in this form. */
export function loginStatus(name: string, login: LoginView): string {
  switch (login.state) {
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
      <p className="connector-login-status" role="status">{status}</p>
    </>
  );
}

function TokenForm({ entry, busy, login, onCancel, onSubmit, onLogin, onCancelLogin }: {
  entry: ConnectorCatalogEntry;
  busy: boolean;
  login: LoginView;
  onCancel: () => void;
  onSubmit: (fields: Record<string, string>) => void;
  onLogin: (fields: Record<string, string>) => void;
  onCancelLogin: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);
  // The buttons swap when a login starts or ends; focus moves to the one that took the removed one's place.
  useFocusRescue(form);
  const ready = entry.fields.every(field => !field.required || values[field.key]?.trim());
  const running = loginRunning(login);
  const paths = entry.login;
  return (
    <form
      ref={form}
      className="connector-form"
      onSubmit={event => {
        event.preventDefault();
        if (ready && !running) onSubmit(values);
      }}
    >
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
      <small>
        {entry.scopesHint}{' '}
        <a href={entry.tokenUrl} target="_blank" rel="noreferrer">{paths ? '查看安装说明' : '去获取密钥'}</a>
      </small>
      {paths?.stateDir && !running && (
        <small className="connector-login-paths">
          登录保存在 <code>{paths.stateDir}</code>。也可以在终端运行 <code>{paths.terminal}</code>，扫码后再点“验证并连接”。
        </small>
      )}
      {paths && login.state !== 'idle' && <LoginProgress entry={entry} login={login} />}
      <div className="connector-form-actions">
        {running ? (
          <button
            // Its own element, not the form's 取消 reused: once the login ends focus moves on to 扫码登录.
            key="cancel-login"
            type="button"
            className="settings-button"
            data-focus-fallback="form"
            disabled={login.state === 'verifying'}
            onClick={onCancelLogin}
          >
            取消
          </button>
        ) : (
          <>
            <button type="button" className="settings-button" onClick={onCancel}>取消</button>
            {paths && (
              <button
                type="button"
                className="settings-button primary"
                data-focus-fallback="form"
                disabled={!ready || busy}
                onClick={() => onLogin(values)}
              >
                扫码登录
              </button>
            )}
            <button type="submit" className={paths ? 'settings-button' : 'settings-button primary'} disabled={!ready || busy}>
              {busy ? '正在验证…' : '验证并连接'}
            </button>
          </>
        )}
      </div>
    </form>
  );
}

export function ConnectorSettingsView(props: ConnectorSettingsViewProps) {
  const { connectors, editing, busy, error, login, onEdit, onInstall, onUninstall, onLogin, onCancelLogin } = props;
  return (
    <section className="settings-group">
      <h3>工作应用</h3>
      <p className="settings-note">{INTRO}</p>
      <div className="settings-card">
        {connectors.map(entry => {
          const status = connectorStatus(entry);
          return (
            <div className="settings-row connector-row" key={entry.id}>
              <div className="settings-row-text">
                <strong>{entry.name}</strong>
                <small className={status.warn ? 'settings-warning' : undefined}>{status.text}</small>
              </div>
              {editing !== entry.id && (
                <div className="settings-row-control">
                  {entry.install && (
                    <button className="settings-button" disabled={busy} onClick={() => onUninstall(entry.id)}>断开</button>
                  )}
                  <button className="settings-button" disabled={busy} onClick={() => onEdit(entry.id)}>
                    {entry.install ? '重新填写' : '连接'}
                  </button>
                </div>
              )}
              {editing === entry.id && (
                <TokenForm
                  entry={entry}
                  busy={busy}
                  login={login}
                  onCancel={() => onEdit(undefined)}
                  onSubmit={fields => onInstall(entry.id, fields)}
                  onLogin={fields => onLogin(entry.id, fields)}
                  onCancelLogin={() => onCancelLogin(entry.id)}
                />
              )}
            </div>
          );
        })}
      </div>
      <p className="settings-note">{WRITE_NOTE}</p>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/**
 * Settings → 连接. Tokens are typed here and sent once to the host; they never come back. A QR login runs on the
 * host; this form only starts, watches and cancels it, and closing Settings cancels it.
 */
export function ConnectorSettings() {
  const [connectors, setConnectors] = useState<ConnectorCatalogEntry[]>([]);
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [login, setLogin] = useState<{ id: string; view: LoginView }>();
  const refresh = useCallback(async () => {
    try {
      setConnectors((await api<{ connectors: ConnectorCatalogEntry[] }>('/api/connectors')).connectors);
    } catch (e) {
      setError(`读取连接状态失败：${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const running = login && loginRunning(login.view) ? login.id : undefined;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      api<LoginView>(`/api/connectors/${running}/login`).then(view => {
        setLogin({ id: running, view });
        if (view.state === 'done') {
          setEditing(undefined);
          void refresh();
        }
      }, (e: Error) => setError(e.message));
    }, LOGIN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);
  // A login left waiting would keep its program running for minutes after the form is gone.
  const pending = useRef<string | undefined>(undefined);
  pending.current = running;
  useEffect(() => () => {
    if (pending.current) void api(`/api/connectors/${pending.current}/login`, undefined, 'DELETE').catch(() => undefined);
  }, []);

  // The form closes only after the host accepted the token, so a rejected token stays editable.
  async function run(action: () => Promise<unknown>, done?: () => void) {
    setBusy(true);
    setError('');
    try {
      await action();
      done?.();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function changeLogin(id: string, request: () => Promise<LoginView>) {
    setError('');
    try {
      setLogin({ id, view: await request() });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
    <ConnectorSettingsView
      connectors={connectors}
      editing={editing}
      busy={busy}
      error={error}
      login={login && login.id === editing ? login.view : IDLE_LOGIN}
      onEdit={id => {
        setEditing(id);
        if (!running) setLogin(undefined);
      }}
      onInstall={(id, fields) => void run(() => api(`/api/connectors/${id}/install`, { fields }), () => setEditing(undefined))}
      onUninstall={id => void run(() => api(`/api/connectors/${id}`, undefined, 'DELETE'))}
      onLogin={(id, fields) => void changeLogin(id, () => api<LoginView>(`/api/connectors/${id}/login`, { fields }))}
      onCancelLogin={id => void changeLogin(id, () => api<LoginView>(`/api/connectors/${id}/login`, undefined, 'DELETE'))}
    />
    <SearchSettings />
    </>
  );
}
