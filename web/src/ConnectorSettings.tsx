import { useCallback, useEffect, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { LoginView } from '../../src/connectors/framework/login';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { DISCONNECT_PENDING, WECOM_CLI_SETUP_REQUIRED } from '../../src/contracts/domain';
import { ApiError, api } from './api';
import { ConfirmDialog } from './ConfirmDialog';
import { LOGIN_INSTALLING, loginRunning, type LoginRequest, TokenForm } from './ConnectorSetup';
import { appName, connectorUsable, EMPTY_GRANT, loadCatalog, type ConnectorCatalog } from './connector-catalog';
import { Icon } from './icons';
import { marketChanged } from './market-changes';
import { MarketAccess } from './MarketAccess';
import { MarketSkills } from './MarketSkills';
import { MarketToolbar, type MarketView } from './MarketToolbar';
import { appGuide, connectorMatches, domesticFirst, matchesTerms, workSkills } from './plugin-market';
import { SettingsContext, type MarketAssistant } from './settings-context';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice, SettingsStatus } from './SettingsGroup';
import { taskFits, taskHint, type WorkTask } from './work-setup';
import './market.css';

const INTRO = '密钥只保存在这台电脑上，不会发给模型。';
const WRITE_NOTE = '助手要在这些应用里发送或新建内容时，都会先生成确认卡，你确认后才发送。';
const NEEDS_REAUTH = '密钥已失效或权限不足，请重新填写';
/** How often the form reads the QR login's progress from the host. */
const LOGIN_REFRESH_MS = 1000;
const IDLE_LOGIN: LoginView = { state: 'idle', qr: false, qrVersion: 0 };
/** After this many failed reads in a row the form stops asking and says so once. */
const LOGIN_READ_FAILURES = 4;
const LOGIN_READ_FAILED = '读取扫码状态失败；请关闭后重新打开设置查看是否已连接';
const WECOM_SETUP_POINTS = [
  'Dailybot 将下载官方 wecom-cli 并安装到应用数据目录。',
  '安装后自动打开二维码，请用手机扫码确认。',
];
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

type ConnectorSettingsViewProps = {
  connectors: ConnectorCatalogEntry[];
  assistant?: MarketAssistant;
  grants?: ConnectorCatalog['grants'];
  onSaved?: (id: string, grant: GrantedResources) => void;
  onReload?: (reconnectId?: string) => void;
  spotlight?: string;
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

export function ConnectorSettingsView(props: ConnectorSettingsViewProps) {
  const {
    connectors, assistant, grants, editing, busy, error, login, loginError = '', loginRequest, wecomSetupConfirmation,
    onEdit, onInstall, onUninstall, onLogin, onCancelLogin,
  } = props;
  const section = useRef<HTMLDivElement>(null);
  const opened = useRef(editing);
  const [picking, setPicking] = useState<string>();
  const [disconnect, setDisconnect] = useState<ConnectorCatalogEntry>();
  const [view, setView] = useState<MarketView>('apps');
  const [search, setSearch] = useState('');
  const [task, setTask] = useState<WorkTask | undefined>(assistant?.task);
  const fromSkills = task && !assistant?.task;
  const heading = useRef<HTMLHeadingElement>(null);
  const apps = connectors.filter(entry => task ? taskFits(task.kind, entry.id) : connectorMatches(entry, search));
  const connected = apps.filter(connectorUsable);
  const skills = workSkills.filter(item => matchesTerms([item.name, item.whenToUse, item.keywords].join(' '), search));
  const visible = view === 'connected' ? connected : apps;
  const counts = { apps: apps.length, connected: connected.length, skills: skills.length };
  const locked = !!editing || !!picking;
  const { spotlight } = props;
  useLayoutEffect(() => {
    if (!task) return;
    heading.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [task]);
  useLayoutEffect(() => {
    if (!spotlight) return;
    const row = section.current?.querySelector<HTMLElement>(`[data-market-app="${CSS.escape(spotlight)}"]`);
    const target = row?.querySelector<HTMLElement>('.market-link-target button, [data-market-prepare]')
      ?? row?.querySelector<HTMLElement>('[data-market-grant]') ?? row?.querySelector<HTMLElement>('[data-connector-edit]');
    target?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [spotlight]);
  // A save can close the form before the refreshed catalog enables its row button.
  useEffect(() => {
    const previous = opened.current;
    if (!editing && busy) return;
    opened.current = editing;
    if (!previous || previous === editing || editing) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    section.current?.querySelector<HTMLElement>(`[data-connector-edit="${previous}"]`)?.focus();
  }, [editing, busy]);
  const inlineError = error && view !== 'skills' && visible.some(entry => entry.id === props.errorConnectorId);
  return (
    <div className="app-connections plugin-market" ref={section} aria-label="插件市场" role="region">
      {task ? (
        <div className="market-task">
          <div>
            <h3 ref={heading} tabIndex={-1}>为「{task.name}」选择一项资料</h3>
            <p>{taskHint[task.kind]}</p>
          </div>
          <SettingsButton disabled={locked || busy} onClick={() => {
            setTask(undefined);
            setView(fromSkills ? 'skills' : 'apps');
            requestAnimationFrame(() => section.current?.querySelector<HTMLElement>('.market-filters [aria-pressed=true]')?.focus());
          }}>{fromSkills ? '返回技能' : '全部插件'}</SettingsButton>
        </div>
      ) : <MarketToolbar
        view={view}
        counts={counts}
        hasConnected={connectors.some(connectorUsable)}
        search={search}
        disabled={locked || busy}
        onView={setView}
        onSearch={setSearch}
      />}
      {task && !apps.length && <SettingsNotice>当前没有适合这项任务的应用。也可以直接把材料粘贴到对话里。</SettingsNotice>}
      {!task && !counts[view] && (
        <div className="market-empty">
          <p role="status">{search ? '没有匹配的结果' : '还没有可用的连接'}</p>
          {view !== 'apps' && counts.apps > 0 &&
            <SettingsButton onClick={() => setView('apps')}>查看 {counts.apps} 个应用插件</SettingsButton>}
          {view !== 'skills' && counts.skills > 0 &&
            <SettingsButton onClick={() => setView('skills')}>查看 {counts.skills} 个技能模板</SettingsButton>}
          {search && <SettingsButton onClick={() => setSearch('')}>清空筛选</SettingsButton>}
        </div>
      )}
      {view === 'skills' ? (
        <MarketSkills key={assistant?.botId} items={skills} assistant={assistant}
          onTask={assistant?.link || assistant?.requestedDomain ? undefined : item => { setTask(item); setView('apps'); }}/>
      ) : (
        <>
          {visible.length > 0 && <div className="settings-card market-apps">
            {visible.map(entry => {
              const status = connectorStatus(entry);
              const expanded = editing === entry.id;
              const guide = appGuide(entry);
              const name = appName(entry);
              return (
                <div className="connector-row" key={entry.id} data-market-app={entry.id} data-expanded={expanded || picking === entry.id}>
                  <div className="settings-row" data-installed={!!entry.install}>
                    <span className="app-mark" data-app={entry.id} aria-hidden="true"/>
                    <div className="settings-row-text">
                      <div className="market-app-title">
                        <strong>{name}</strong>
                        {entry.id === 'feishu' && !entry.install && <span>Lark</span>}
                        <small><SettingsStatus state={status.state}>{status.text}</SettingsStatus></small>
                      </div>
                      <span className="market-summary">{guide.summary}</span>
                    </div>
                    {!expanded && (
                      <div className="settings-row-control">
                        {!entry.install && guide.method && <span className="market-method">{guide.method}</span>}
                        {entry.install && <SettingsButton disabled={busy || locked} onClick={() => setDisconnect(entry)}>
                          断开
                        </SettingsButton>}
                        <SettingsButton
                          data-connector-edit={entry.id}
                          disabled={busy || !!picking}
                          onClick={() => onEdit(entry.id)}
                        >{editLabel(entry)}</SettingsButton>
                      </div>
                    )}
                  </div>
                  {expanded ? (
                    <TokenForm
                      entry={entry}
                      suggestedDomain={entry.id === 'feishu' ? assistant?.link?.domain ?? assistant?.requestedDomain : undefined}
                      busy={busy}
                      validationError={entry.id === props.errorConnectorId ? error : undefined}
                      loginError={loginError}
                      login={login}
                      loginRequest={loginRequest}
                      onCancel={() => onEdit(undefined)}
                      onSubmit={fields => onInstall(entry.id, fields)}
                      onLogin={fields => onLogin(entry.id, fields)}
                      onCancelLogin={() => onCancelLogin(entry.id)}
                    />
                  ) : assistant && connectorUsable(entry) && (
                    <MarketAccess
                      key={JSON.stringify([assistant.botId, entry.install?.revision, task?.kind])}
                      assistant={assistant}
                      task={task}
                      entry={entry}
                      grant={grants?.[entry.id] ?? EMPTY_GRANT}
                      picking={picking === entry.id}
                      disabled={busy || locked}
                      onPick={open => setPicking(open ? entry.id : undefined)}
                      onSaved={grant => {
                        props.onSaved?.(entry.id, grant);
                        setPicking(undefined);
                      }}
                      onReload={intent => {
                        setPicking(undefined);
                        // A row that needs login disappears from the connected-only filter.
                        if (intent === 'reconnect') setView('apps');
                        props.onReload?.(intent === 'reconnect' ? entry.id : undefined);
                      }}
                    />
                  )}
                  {!expanded && inlineError && entry.id === props.errorConnectorId && (
                    <SettingsNotice error>{error}</SettingsNotice>
                  )}
                </div>
              );
            })}
          </div>}
          <p className="market-footnote">
            <Icon name="shield"/>
            <span>{INTRO}{!assistant && '连接后，请在助手详情选择它能用的资料。'}{WRITE_NOTE}</span>
          </p>
        </>
      )}
      {error && !inlineError && <SettingsNotice error>{error}</SettingsNotice>}
      {disconnect && (
        <ConfirmDialog
          title={`断开 ${appName(disconnect)}？`}
          points={['所有助手都将失去此连接的访问权限。', '重新连接后，需要重新选择可用的资料。']}
          confirmLabel="确认断开"
          busyLabel="正在断开…"
          busy={busy}
          onCancel={() => setDisconnect(undefined)}
          onConfirm={() => {
            setDisconnect(undefined);
            onUninstall(disconnect.id);
          }}
        />
      )}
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
  const settings = useContext(SettingsContext);
  const assistant = settings?.marketAssistant;
  return <Market key={assistant?.botId} assistant={assistant} target={settings?.marketApp}/>;
}

function Market({ assistant, target }: { assistant?: MarketAssistant; target?: string }) {
  const [catalog, setCatalog] = useState<ConnectorCatalog>();
  const [loadError, setLoadError] = useState('');
  const botId = assistant?.botId;
  const firstTarget = useRef(target);
  const loadVersion = useRef(0);
  const connectors = catalog?.connectors ?? [];
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; connectorId?: string }>();
  const [loginError, setLoginError] = useState('');
  const [login, setLogin] = useState<{ id: string; view: LoginView }>();
  const [loginRequest, setLoginRequest] = useState<LoginRequest>();
  const [wecomSetupFields, setWecomSetupFields] = useState<Record<string, string>>();
  const formVersion = useRef(0);
  useEffect(() => () => {
    formVersion.current += 1;
    loadVersion.current += 1;
  }, []);
  const refresh = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoadError('');
    try {
      const fresh = await loadCatalog(botId);
      if (version !== loadVersion.current) return;
      setCatalog({ ...fresh, connectors: domesticFirst(fresh.connectors) });
      const requested = fresh.connectors.find(entry => entry.id === firstTarget.current);
      firstTarget.current = undefined;
      if (requested && !connectorUsable(requested) && !requested.install?.disconnectPending) setEditing(requested.id);
    } catch (e) {
      if (version === loadVersion.current) {
        setCatalog(undefined);
        setLoadError(`读取连接状态失败：${(e as Error).message}`);
      }
    }
  }, [botId]);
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
          marketChanged('connectors');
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
      marketChanged('connectors');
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

  if (!catalog) return loadError ? (
    <SettingsNotice error>{loadError} <SettingsButton onClick={() => void refresh()}>重试</SettingsButton></SettingsNotice>
  ) : <SettingsNotice>正在读取应用和授权…</SettingsNotice>;
  return (
    <ConnectorSettingsView
      spotlight={target}
      assistant={assistant}
      grants={catalog.grants}
      onReload={reconnectId => {
        // Re-read the account before offering setup. A different tab might already have reconnected it.
        firstTarget.current = reconnectId;
        setBusy(true);
        marketChanged('connectors');
        void refresh().finally(() => setBusy(false));
      }}
      onSaved={(id, grant) => {
        setCatalog(previous => previous && ({ ...previous, grants: { ...previous.grants, [id]: grant } }));
        marketChanged('connectors');
      }}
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
