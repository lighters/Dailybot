import { SettingsStatus } from './SettingsGroup';
import type { ConnectionStatus } from './ModelPanel';

const LABELS = {
  connected: '已连接',
  needs_reauth: '需要重新连接',
  disconnected: '未连接',
  pending: '等待完成授权',
  unconfigured: '未配置',
};

export function ModelConnectionStatus({ status, label }: {
  status: ConnectionStatus | 'pending' | 'unconfigured';
  label?: string;
}) {
  return <SettingsStatus state={status}>{label ?? LABELS[status]}</SettingsStatus>;
}
