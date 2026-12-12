import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { LoginView } from '../../src/connectors/framework/login';
import type { ConnectorCatalogEntry } from '../../src/connectors/framework/service';
import { setupGuide } from './ConnectorSetupHelp';
import { useFocusRescue } from './modal';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';

const LOGIN_STARTING = '正在准备扫码登录…';
export const LOGIN_INSTALLING = '正在下载安装企业微信连接组件…';
/** For a QR-login connector, the submit button only checks a login made in a terminal. */
const TERMINAL_VERIFY = '已在终端登录，验证';

export type LoginRequest = 'starting' | 'installing';
export const loginRunning = (login: LoginView) => ['installing', 'starting', 'waiting_for_scan', 'verifying'].includes(login.state);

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
    case 'cancelled':
      return '已取消扫码登录';
    case 'failed':
      return login.message ?? '登录没有完成，请重新扫码';
    // The last scan can be done even after its authorization expired. The catalog owns connection status.
    case 'done':
    case 'idle':
      return '';
  }
}

function LoginProgress({ entry, login }: { entry: ConnectorCatalogEntry; login: LoginView }) {
  const status = loginStatus(entry.name, login);
  if (!status) return null;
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

export function TokenForm({
  entry, busy, loginError, validationError, login, loginRequest, onCancel, onSubmit, onLogin, onCancelLogin, suggestedDomain,
}: {
  entry: ConnectorCatalogEntry;
  suggestedDomain?: string;
  busy: boolean;
  loginError: string;
  validationError?: string;
  login: LoginView;
  loginRequest?: LoginRequest;
  onCancel: () => void;
  onSubmit: (fields: Record<string, string>) => void;
  onLogin: (fields: Record<string, string>) => void;
  onCancelLogin: () => void;
}) {
  const domain = entry.fields.find(field => field.key === 'domain' && field.options);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const defaults = Object.fromEntries(entry.fields.flatMap(field =>
      field.defaultValue !== undefined ? [[field.key, field.defaultValue]] : []));
    if (!entry.install && suggestedDomain && domain?.options?.some(option => option.value === suggestedDomain)) {
      defaults[domain.key] = suggestedDomain;
    }
    return defaults;
  });
  const selected = domain?.options?.find(option => option.value === values[domain.key]);
  const tokenUrl = selected?.tokenUrl ?? entry.tokenUrl;
  const guide = setupGuide(entry, selected?.value);
  const changingService = entry.install && selected && selected.value !== domain?.defaultValue;
  const warningId = useId();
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
    const current = form.current;
    if (!current) return;
    if (!window.matchMedia('(pointer: coarse)').matches) {
      const first = paths ? '.connector-setup-help summary' : 'input, select';
      current.querySelector<HTMLElement>(first)?.focus({ preventScroll: true });
    }
    current.closest('.connector-row')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [entry.id, !!paths]);
  useLayoutEffect(() => {
    // Reveal the QR controls before useFocusRescue looks for the replacement button.
    if (showingQr) form.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [showingQr]);
  useLayoutEffect(() => {
    if (loginRequest || loginError || validationError || installing) {
      actions.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }, [loginRequest, loginError, validationError, installing]);
  const credentialFields = (
    <>
      {entry.fields.map(field => (
        <label key={field.key}>
          <span>{field.label}</span>
          {field.options ? <select
            value={values[field.key] ?? ''}
            disabled={busy || running}
            onChange={event => {
              // Never carry even a partial secret from one service domain to another.
              setValues({ [field.key]: event.target.value });
            }}
          >
            {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select> : <input
            type={field.sensitive ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            placeholder={guide.placeholders?.[field.key] ?? field.placeholder}
            value={values[field.key] ?? ''}
            disabled={busy || running}
            onChange={event => setValues({ ...values, [field.key]: event.target.value })}
          />}
        </label>
      ))}
    </>
  );
  return (
    <form
      ref={form}
      className="connector-form"
      aria-label={`${entry.name}连接设置`}
      aria-describedby={entry.install ? warningId : undefined}
      onSubmit={event => {
        event.preventDefault();
        if (ready && !running && !busy) onSubmit(values);
      }}
    >
      {!running && guide.note && <p className="settings-note">{guide.note}</p>}
      {paths ? (
        !running && (
          <div className="connector-login-guides">
            {guide.help}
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
          </div>
        )
      ) : (
        <>
          <div className="market-fields">{credentialFields}</div>
          <div className="market-help">
            <a href={tokenUrl} target="_blank" rel="noreferrer">去获取密钥</a>
            {guide.help ?? (
              <details>
                <summary>需要哪些权限？</summary>
                <small>{entry.scopesHint}</small>
              </details>
            )}
          </div>
        </>
      )}
      {entry.install && (
        <p className="settings-warning" id={warningId}>
          {!changingService && entry.install.status === 'needs_reauth' && (paths ? '恢复连接请用原账号扫码。' : '恢复连接请使用原账号的凭据。')}
          {changingService ? '切换服务后需重新填写凭据。验证成功后，原服务的授权和待确认操作将失效。'
            : entry.writable && '重连成功后，此应用的待确认操作将失效。'}
          {!changingService && '更换账号后，'}所有助手需重新授权，相关计划可能暂停。
          重连后请重新选择草稿和计划中限定的应用资料。
        </p>
      )}
      {loginRequest && <SettingsNotice>{loginRequest === 'installing' ? LOGIN_INSTALLING : LOGIN_STARTING}</SettingsNotice>}
      {paths && !loginRequest && <LoginProgress entry={entry} login={login} />}
      {paths && loginError && <SettingsNotice error>{loginError}</SettingsNotice>}
      {validationError && (
        <SettingsNotice error>{validationError.replace(/请在设置 → 连接里重新填写$/u, '请重新填写后验证')}</SettingsNotice>
      )}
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
