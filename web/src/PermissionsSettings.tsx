import { useCallback, useEffect, useState } from 'react';
import type { BotPermissions, PermissionOverview } from '../../src/bots/permissions';
import { api } from './api';
import { MODE_LABELS } from './ComputerSettings';

// Overview and revoke only: granting stays in 助手详情 → 能力 and 设置 → 电脑 (Design.md 入口清单, 设置分区).
const INTRO = '这里列出每个助手现在能做什么。要授予新的权限，在助手详情 → 能力里打开。';
const EFFECT = '撤销后立即生效：助手详情随之更新，下一次任务不再带上这一项。';
const WEB_TITLE = '读取公开网页与联网搜索';
const COMPUTER_TITLE = '在这台电脑上执行命令';

export type Revoke =
  | { kind: 'web'; bot: BotPermissions }
  | { kind: 'connector'; bot: BotPermissions; connectorId: string; resource: string }
  | { kind: 'skill'; bot: BotPermissions; skillId: string }
  | { kind: 'computer' };

/** One key per item, so only the row being revoked is disabled while its request runs. */
export function revokeKey(item: Revoke): string {
  if (item.kind === 'computer') return 'computer';
  if (item.kind === 'web') return `${item.bot.botId}:web`;
  if (item.kind === 'skill') return `${item.bot.botId}:skill:${item.skillId}`;
  return `${item.bot.botId}:${item.connectorId}:${item.resource}`;
}

type RowProps = {
  title: string;
  note: string;
  label: string;
  action: string;
  item: Revoke;
  busy?: string;
  onRevoke: (item: Revoke) => void;
};

function Row({ title, note, label, action, item, busy, onRevoke }: RowProps) {
  return (
    <div className="settings-row">
      <div className="settings-row-text"><strong>{title}</strong><small>{note}</small></div>
      <div className="settings-row-control">
        <button className="settings-button" aria-label={label} disabled={busy !== undefined} onClick={() => onRevoke(item)}>
          {busy === revokeKey(item) ? '正在撤销…' : action}
        </button>
      </div>
    </div>
  );
}

function BotGroup({ bot, busy, onRevoke }: { bot: BotPermissions; busy?: string; onRevoke: (item: Revoke) => void }) {
  const resources = bot.connectors.flatMap(connector => connector.resources.map(resource => ({ connector, resource })));
  const empty = !bot.web.on && !resources.length && !bot.skills.items.length;
  return (
    <section className="settings-group">
      <h3>{bot.name}</h3>
      <div className="settings-card">
        {bot.web.on && (
          <Row
            title={WEB_TITLE}
            note="只读，不登录任何网站"
            label={`撤销${bot.name}的${WEB_TITLE}`}
            action="撤销"
            item={{ kind: 'web', bot }}
            busy={busy}
            onRevoke={onRevoke}
          />
        )}
        {resources.map(({ connector, resource }) => (
          <Row
            key={`${connector.connectorId}:${resource}`}
            title={`${connector.name}：${resource}`}
            note={connector.status === 'needs_reauth'
              ? `${connector.resourceLabel} · 令牌已失效，撤销仍会生效`
              : `${connector.resourceLabel} · 可读取，发送前先确认`}
            label={`撤销${bot.name}的${connector.name}${connector.resourceLabel}“${resource}”`}
            action="撤销"
            item={{ kind: 'connector', bot, connectorId: connector.connectorId, resource }}
            busy={busy}
            onRevoke={onRevoke}
          />
        ))}
        {bot.skills.items.map(skill => (
          <Row
            key={skill.skillId}
            title={`技能：${skill.name}`}
            note="按这项做法工作"
            label={`撤销${bot.name}的技能“${skill.name}”`}
            action="撤销"
            item={{ kind: 'skill', bot, skillId: skill.skillId }}
            busy={busy}
            onRevoke={onRevoke}
          />
        ))}
        {empty && <p className="settings-note">没有授予任何权限</p>}
      </div>
    </section>
  );
}

type PermissionsViewProps = { overview: PermissionOverview; busy?: string; error: string; onRevoke: (item: Revoke) => void };

export function PermissionsView({ overview, busy, error, onRevoke }: PermissionsViewProps) {
  const { execution, local } = overview.computer;
  return (
    <>
      <p className="settings-note">{INTRO}{EFFECT}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {overview.bots.map(bot => <BotGroup key={bot.botId} bot={bot} busy={busy} onRevoke={onRevoke}/>)}
      <section className="settings-group">
        <h3>这台电脑</h3>
        <div className="settings-card">
          {execution !== 'off' && local ? (
            <Row
              title={COMPUTER_TITLE}
              note={`${MODE_LABELS[execution]} · 对所有助手生效`}
              label={`关闭${COMPUTER_TITLE}`}
              action="关闭"
              item={{ kind: 'computer' }}
              busy={busy}
              onRevoke={onRevoke}
            />
          ) : (
            <div className="settings-row">
              <div className="settings-row-text">
                <strong>{COMPUTER_TITLE}</strong>
                <small>{MODE_LABELS[execution]} · 对所有助手生效{execution !== 'off' ? ' · 请在电脑上修改' : ''}</small>
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}

// Each revoke sends what this page last read (a revision, or the grant list), so a change made elsewhere is a 409.
function send(item: Revoke): Promise<unknown> {
  if (item.kind === 'computer') return api('/api/computer/settings', { execution: 'off' }, 'PUT');
  const { bot } = item;
  if (item.kind === 'web') {
    return api(`/api/bots/${bot.botId}/capabilities`, { expectedRevision: bot.web.revision, patch: { web: false } }, 'PATCH');
  }
  if (item.kind === 'skill') {
    const skillIds = bot.skills.items.map(skill => skill.skillId).filter(id => id !== item.skillId);
    return api(`/api/bots/${bot.botId}/skills`, { skillIds, expectedRevision: bot.skills.revision }, 'PUT');
  }
  const expected = bot.connectors.find(connector => connector.connectorId === item.connectorId)?.resources ?? [];
  const resources = expected.filter(resource => resource !== item.resource);
  return api(`/api/bots/${bot.botId}/connectors/${item.connectorId}`, { resources, expected }, 'PUT');
}

/** Settings → 权限. No props: it reads /api/permissions and revokes through each grant's own endpoint. */
export function PermissionsSettings() {
  const [overview, setOverview] = useState<PermissionOverview>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setOverview(await api<PermissionOverview>('/api/permissions', undefined, 'GET'));
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取权限');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const onRevoke = async (item: Revoke) => {
    setBusy(revokeKey(item));
    setError('');
    try {
      await send(item);
    } catch (e) {
      setError(e instanceof Error ? e.message : '撤销失败，请重试');
    }
    await load();
    setBusy(undefined);
  };
  if (!overview) return <p className="settings-note" role="status">{error || '正在读取权限…'}</p>;
  return <PermissionsView overview={overview} busy={busy} error={error} onRevoke={item => void onRevoke(item)}/>;
}
