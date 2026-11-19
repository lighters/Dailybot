import { useCallback, useEffect, useState } from 'react';
import type { NotificationRecord } from '../../src/notifications/service';
import { api } from './api';
import { SettingsGroup, SettingsRow } from './SettingsGroup';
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
  onTest: () => void | Promise<void>;
};

export function NotificationSettingsView({ status, desktop, testing, error, onTest }: NotificationSettingsViewProps) {
  const line = clientLine(status.client);
  const needsSystemSettings = status.client?.connected && (status.client.permission === 'denied' || status.client.permission === 'unknown');
  return (
    <>
      <SettingsGroup
        title="系统通知"
        footer={<>
          {!desktop && <p className="settings-note">{BROWSER_NOTE}</p>}
          {error && <p className="error" role="alert">{error}</p>}
        </>}
      >
        <SettingsRow title="macOS 通知权限" description={line.text} warning={line.warn}>
          {desktop && needsSystemSettings && (
            <SettingsButton render={<a href="dailybot-client://notification-settings" />}>打开系统设置</SettingsButton>
          )}
        </SettingsRow>
        <SettingsRow title="测试通知" description={TEST_NOTE}>
          <SettingsButton
            busy={testing}
            pendingAnnouncement="正在发送测试通知"
            data-agent-confirm="向这台电脑发送一条测试通知"
            onClick={onTest}
          >
            发送测试通知
          </SettingsButton>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="最近通知">
        {status.recent.length === 0 ? (
          <SettingsRow description="还没有通知" />
        ) : (
          status.recent.map(record => (
            <SettingsRow
              key={record.id}
              title={record.title}
              description={`${new Date(record.createdAt).toLocaleString('zh-CN', TIME_FORMAT)} · ${deliveryLabel(record)}`}
            />
          ))
        )}
      </SettingsGroup>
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
    return api('/api/notifications/test', {})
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
