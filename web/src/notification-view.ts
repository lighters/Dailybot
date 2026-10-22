import type { ClientPermission, NotificationRecord } from '../../src/notifications/service';

export type Delivery = Pick<NotificationRecord, 'status' | 'reason' | 'seenAt'> & { kind?: NotificationRecord['kind'] };
export type NotificationClient = { permission: ClientPermission; connected: boolean };

const STATUS_LABELS: Record<NotificationRecord['status'], string> = {
  pending: '等待 Mac 客户端发出通知',
  sending: '正在发出通知',
  sent: '系统通知已发出',
  failed: '系统通知未发出',
  unknown: '通知可能未发出（客户端中途退出）',
  skipped: '没有弹出通知',
};

const REASON_LABELS: Record<NonNullable<NotificationRecord['reason']>, string> = {
  'permission-denied': '系统通知已关闭',
  'system-error': '系统拒绝了通知',
  stale: '客户端离开超过 12 小时',
  seen: '已在应用里看到',
  unchanged: '没有变化，未提醒',
};

/** One line per run: whether the system notification went out, and whether the result was read. */
export function deliveryLabel(shown: Delivery): string {
  // A result read before the client came for it is skipped as seen on the client's next poll; say so now.
  const delivery: Delivery = shown.status === 'pending' && shown.seenAt && shown.reason === undefined && shown.kind !== 'test'
    ? { ...shown, status: 'skipped', reason: 'seen' }
    : shown;
  const reason = delivery.reason ? `（${REASON_LABELS[delivery.reason]}）` : '';
  // An unchanged run is marked seen by the host, not by the user, so it claims neither.
  const seen = delivery.kind === 'test' || delivery.reason === 'unchanged' ? '' : delivery.seenAt ? ' · 已查看' : ' · 未查看';
  return `${STATUS_LABELS[delivery.status]}${reason}${seen}`;
}

export function deliveryFailed(delivery: Delivery): boolean {
  return delivery.status === 'failed' || delivery.status === 'unknown';
}

const UNKNOWN_PERMISSION_LINE =
  '客户端读不到 macOS 的通知权限。计划结果会交给系统弹出；如果一直没看到通知，请在系统设置里检查 Dailybot 的通知。';

/** What the Settings section says about the Mac client and macOS permission. */
export function clientLine(client: NotificationClient | undefined): { text: string; warn: boolean } {
  if (!client || !client.connected) {
    return { text: 'Mac 客户端没有运行。计划照常执行，结果在聊天里显示为未读；客户端重新打开后补发 12 小时内的通知。', warn: true };
  }
  switch (client.permission) {
    case 'granted':
      return { text: '已允许。计划到点后，结果会以系统通知弹出。', warn: false };
    case 'denied':
      return { text: '系统通知已关闭。计划结果只会在聊天里显示为未读，可在系统设置里为 Dailybot 打开通知。', warn: true };
    case 'not-determined':
      return { text: '尚未询问。第一次有计划结果或发送测试通知时，macOS 会询问是否允许。', warn: false };
    case 'unknown':
      return { text: UNKNOWN_PERMISSION_LINE, warn: false };
    case 'unsupported':
      return { text: '这个客户端构建不支持系统通知（未打包的开发版本）。', warn: true };
  }
}
