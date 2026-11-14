import { useEffect, useState } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { SettingsButton } from './SettingsButton';
import { api, ApiError } from './api';
import { useSettingsHooks } from './settings-context';
import { THEME_LABELS, THEMES } from './theme';

type DeviceStatus = { localAuthorization: boolean; requiresPairing: boolean };
type Invite = { enabled: boolean; pairingCode?: string; urls?: string[]; message?: string };

const LOCAL_ONLY = '只能在运行 Dailybot 的这台电脑上通过 localhost 或 127.0.0.1 生成配对码。';

export function GeneralSettings() {
  const hooks = useSettingsHooks();
  return (
    <>
      <section className="settings-group">
        <h3>外观</h3>
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-row-text"><strong>主题</strong><small>跟随系统，或固定浅色、深色；只保存在这台设备</small></div>
            <div className="settings-row-control">
              <SegmentedControl
                className="settings-theme-control"
                aria-label="主题"
                value={hooks.theme}
                onValueChange={value => {
                  const theme = THEMES.find(theme => theme === value);
                  if (theme) hooks.onTheme(theme);
                }}
              >
                {THEMES.map(theme => (
                  <SegmentedControlItem key={theme} value={theme}>{THEME_LABELS[theme]}</SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          </div>
          <div className="settings-row settings-switch-row">
            <div className="settings-row-text"><strong>显示隐藏与归档的助手</strong><small>左栏也列出你隐藏或归档的助手</small></div>
            <div className="settings-row-control">
              <Switch
                className="settings-switch"
                checked={hooks.showAll}
                aria-label="显示隐藏与归档的助手"
                onCheckedChange={checked => {
                  if (checked !== hooks.showAll) hooks.onToggleShowAll();
                }}
              >
                <SwitchThumb />
              </Switch>
            </div>
          </div>
        </div>
      </section>
      <PhoneAccess/>
    </>
  );
}

function PhoneAccess() {
  const [status, setStatus] = useState<DeviceStatus>();
  const [invite, setInvite] = useState<Invite>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<DeviceStatus>('/api/devices/status')
      .then(setStatus)
      .catch((e: Error) => setMessage(`读取设备状态失败：${e.message}`));
  }, []);
  async function createInvite() {
    setBusy(true);
    setMessage('');
    try {
      setInvite(await api<Invite>('/api/devices/invite', {}));
    } catch (e) {
      const refused = e instanceof ApiError && (e.status === 401 || e.status === 403);
      setMessage(refused ? LOCAL_ONLY : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(`${label}已复制`);
    } catch {
      setMessage(`没能自动复制，请长按或选中${label}手动复制。`);
    }
  }
  const lan = status?.requiresPairing ?? false;
  return (
    <section className="settings-group">
      <h3>在手机上使用</h3>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <strong>局域网访问</strong>
            <small>{lan ? '同一 Wi-Fi 的手机配对后可以打开这个工作台' : '目前只有这台电脑能打开；启用局域网访问见运行说明'}</small>
          </div>
          <div className="settings-row-control">
            <span className={lan ? 'settings-state on' : 'settings-state'}>{status ? (lan ? '已开启' : '未开启') : '读取中'}</span>
          </div>
        </div>
        {lan && (
          <div className="settings-row">
            <div className="settings-row-text">
              <strong>配对新设备</strong>
              <small>{status?.localAuthorization ? '生成一次性配对码，在手机上输入；配对保留 90 天' : LOCAL_ONLY}</small>
            </div>
            {status?.localAuthorization && (
              <div className="settings-row-control">
                <SettingsButton
                  disabled={busy}
                  focusableWhenDisabled
                  pendingAnnouncement="正在生成配对码"
                  data-agent-confirm="生成允许新设备配对的访问码"
                  onClick={createInvite}
                >
                  生成配对码
                </SettingsButton>
              </div>
            )}
          </div>
        )}
        {invite && (
          <div className="settings-row settings-invite" data-agent-hidden>
            {invite.enabled ? (
              <>
                <p>
                  配对码 <strong>{invite.pairingCode}</strong>
                  <SettingsButton onClick={() => copy(invite.pairingCode ?? '', '配对码')}>复制配对码</SettingsButton>
                </p>
                {invite.urls?.map(url => (
                  <p key={url}>
                    <a href={url} target="_blank" rel="noreferrer">{url}</a>
                    <SettingsButton onClick={() => copy(url, '地址')}>复制地址</SettingsButton>
                  </p>
                ))}
              </>
            ) : <p>{invite.message}</p>}
          </div>
        )}
      </div>
      {message && <p className="settings-note" role="status">{message}</p>}
    </section>
  );
}
