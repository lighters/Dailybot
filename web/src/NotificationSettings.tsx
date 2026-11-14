import { useCallback, useEffect, useState } from 'react';
import type { NotificationRecord } from '../../src/notifications/service';
import { api } from './api';
import { SettingsButton } from './SettingsButton';
import { subscribeProductEvents } from './events';
import { clientLine, deliveryLabel, type NotificationClient } from './notification-view';

export type NotificationStatus = { client?: NotificationClient; recent: NotificationRecord[] };

const BROWSER_NOTE = '系统通知由这台电脑上的 Mac 客户端发出；手机和浏览器里只显示未读。';
const TIME_FORMAT: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' };
const TEST_NOTE = '测试通知会经过和计划结果相同的路径，结果显示在下方的最近通知里。';

type NotificationSettingsViewProps = {
  status: NotificationStatus;
  desktop: boolean;
  testing: boolean;
  error: string;
  onTest: () => void;
};

export function NotificationSettingsView({ status, desktop, testing, error, onTest }: NotificationSettingsViewProps) {
  const line = clientLine(status.client);
  const needsSystemSettings = status.client?.connected && (status.client.permission === 'denied' || status.client.permission === 'unknown');
  return (
    <>
      <section className="settings-group">
        <h3>系统通知</h3>
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-row-text">
              <strong>macOS 通知权限</strong>
              <small className={line.warn ? 'settings-warning' : undefined}>{line.text}</small>
            </div>
            {desktop && needsSystemSettings && (
              <div className="settings-row-control">
                <SettingsButton render={<a href="dailybot-client://notification-settings" />}>打开系统设置</SettingsButton>
              </div>
            )}
          </div>
          <div className="settings-row">
            <div className="settings-row-text"><strong>测试通知</strong><small>{TEST_NOTE}</small></div>
            <div className="settings-row-control">
              <SettingsButton
                disabled={testing}
                focusableWhenDisabled
                aria-busy={testing || undefined}
                data-agent-confirm="向这台电脑发送一条测试通知"
                onClick={onTest}
              >
                发送测试通知
              </SettingsButton>
            </div>
          </div>
        </div>
        {!desktop && <p className="settings-note">{BROWSER_NOTE}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      <section className="settings-group">
        <h3>最近通知</h3>
        <div className="settings-card">
          {status.recent.length === 0 ? (
            <div className="settings-row"><div className="settings-row-text"><small>还没有通知</small></div></div>
          ) : (
            status.recent.map(record => (
              <div className="settings-row" key={record.id}>
                <div className="settings-row-text">
                  <strong>{record.title}</strong>
                  <small>{new Date(record.createdAt).toLocaleString('zh-CN', TIME_FORMAT)} · {deliveryLabel(record)}</small>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}

/** Settings → 通知. Reads /api/notifications and follows its changes. */
export function NotificationSettings() {
  const [status, setStatus] = useState<NotificationStatus>();
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setStatus(await api<NotificationStatus>('/api/notifications'));
    } catch (e) {
      setError(`读取通知状态失败：${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    void refresh();
    return subscribeProductEvents({
      onEvents: events => {
        if (events.some(event => event.type === 'notification.updated')) void refresh();
      },
      onReset: () => void refresh(),
      onConnection: () => {},
    });
  }, [refresh]);
  const sendTest = () => {
    setTesting(true);
    setError('');
    api('/api/notifications/test', {})
      .then(refresh)
      .catch((e: Error) => setError(`发送测试通知失败：${e.message}`))
      .finally(() => setTesting(false));
  };
  if (!status) return error ? <p className="error" role="alert">{error}</p> : <p className="settings-note">正在读取通知状态…</p>;
  return (
    <NotificationSettingsView
      status={status}
      desktop={document.documentElement.dataset.shell === 'desktop'}
      testing={testing}
      error={error}
      onTest={sendTest}
    />
  );
}
