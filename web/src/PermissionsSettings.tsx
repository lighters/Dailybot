import { useCallback, useEffect, useRef, useState } from 'react';
import type { BotPermissions, PermissionOverview } from '../../src/bots/permissions';
import type { ConnectorGrantView } from '../../src/connectors/framework/service';
import { api, ApiError } from './api';
import { grantTitle, grantVerb } from './BotConnectors';
import { sendOnly } from './connector-catalog';
import { marketChanged } from './market-changes';
import { MODE_LABELS } from './ComputerSettings';
import { ConfirmDialog } from './ConfirmDialog';
import { SettingsButton } from './SettingsButton';
import { SettingsGroup, SettingsNotice, SettingsRow } from './SettingsGroup';

// Overview and revoke only: granting stays in 助手详情 → 能力 and 设置 → 电脑 (Design.md 入口清单, 设置分区).
const INTRO = '这里列出每个助手现在能做什么。要授予新的权限，在助手详情 → 能力里打开。';
const EFFECT = '连接器与电脑的撤销立即生效，正在进行的任务也不能再用；读网页与技能从下一次任务起不再带上。';
const WEB_TITLE = '读取公开网页与联网搜索';
const COMPUTER_TITLE = '在这台电脑上执行命令';
const COMPUTER_GROUP = 'computer';

type Revoke =
  | { kind: 'web'; bot: BotPermissions }
  | { kind: 'connector'; bot: BotPermissions; connector: ConnectorGrantView; resource: string }
  | { kind: 'skill'; bot: BotPermissions; skillId: string; name: string }
  | { kind: 'computer' };

/** Names the row being revoked, so that row can say 正在撤销… while every revoke waits for it to finish. */
function revokeKey(item: Revoke): string {
  if (item.kind === 'computer') return COMPUTER_GROUP;
  if (item.kind === 'web') return `${item.bot.botId}:web`;
  if (item.kind === 'skill') return `${item.bot.botId}:skill:${item.skillId}`;
  return `${item.bot.botId}:${item.connector.connectorId}:${item.resource}`;
}

/** "Daily 的技能“周报”" for text on screen; the button's spoken name runs it together (gap ''). */
// Visible text sets Latin words off from Chinese with a space; accessible names stay unspaced.
const LATIN_EDGE = /[A-Za-z0-9]/u;

function join(parts: readonly string[], gap: string): string {
  return parts.reduce((text, part) => {
    const edge = LATIN_EDGE.test(text.slice(-1)) || LATIN_EDGE.test(part.charAt(0));
    return text && part && edge ? `${text}${gap}${part}` : `${text}${part}`;
  }, '');
}

function describe(item: Revoke, gap = ' '): string {
  if (item.kind === 'computer') return COMPUTER_TITLE;
  const owner = [item.bot.name, '的'];
  if (item.kind === 'web') return join([...owner, WEB_TITLE], gap);
  if (item.kind === 'skill') return join([...owner, `技能“${item.name}”`], gap);
  const title = grantTitle(item.connector.titles, item.resource);
  return join([...owner, item.connector.name, `${item.connector.resourceLabel}“${title}”`], gap);
}

const confirmable = (item: Revoke) => item.kind === 'connector' || item.kind === 'computer';
const groupOf = (item: Revoke) => (item.kind === 'computer' ? COMPUTER_GROUP : item.bot.botId);

type RowProps = {
  title: string;
  note: string;
  action: string;
  item: Revoke;
  busy?: string;
  onRevoke: (item: Revoke) => void;
};

function Row({ title, note, action, item, busy, onRevoke }: RowProps) {
  const key = revokeKey(item);
  return (
    <SettingsRow title={title} description={note} inlineControl>
      <SettingsButton
        data-revoke={key}
        aria-label={`${action}${describe(item, '')}`}
        busy={busy === key}
        disabled={busy !== undefined}
        onClick={() => onRevoke(item)}
      >
        {busy === key ? `正在${action}…` : action}
      </SettingsButton>
    </SettingsRow>
  );
}

// A title such as "群 · 周会群" already names its kind, so the note does not repeat the connector's resource label.
const KIND_PREFIX = /^\S+ · /u;

// Per item: a connector that sends to chats may still only read its documents. 发送前先确认 is said here on purpose:
// this page lists grants without the chat around them, so it restates that a write waits for a confirmation card.
function writeNote(connector: ConnectorGrantView, resource: string): string {
  if (sendOnly(connector.connectorId, resource)) return '仅可发送，发送前先确认';
  const writable = connector.writable.includes(resource);
  const verb = `${grantVerb(writable)}${writable ? '，发送前先确认' : ''}`;
  const named = Object.hasOwn(connector.titles, resource) && KIND_PREFIX.test(connector.titles[resource]);
  return named ? verb : `${connector.resourceLabel} · ${verb}`;
}

function BotGroup({ bot, busy, onRevoke }: { bot: BotPermissions; busy?: string; onRevoke: (item: Revoke) => void }) {
  const resources = bot.connectors.flatMap(connector => connector.resources.map(resource => ({ connector, resource })));
  const empty = !bot.web.on && !resources.length && !bot.skills.items.length;
  return (
    <SettingsGroup title={bot.name} focusGroup={bot.botId}>
      {bot.web.on && (
        <Row title={WEB_TITLE} note="只读，不登录任何网站" action="撤销" item={{ kind: 'web', bot }} busy={busy} onRevoke={onRevoke}/>
      )}
      {resources.map(({ connector, resource }) => (
        <Row
          key={`${connector.connectorId}:${resource}`}
          title={`${connector.name}：${grantTitle(connector.titles, resource)}`}
          note={connector.status === 'needs_reauth'
            ? `${connector.resourceLabel} · 令牌已失效，撤销仍会生效`
            : writeNote(connector, resource)}
          action="撤销"
          item={{ kind: 'connector', bot, connector, resource }}
          busy={busy}
          onRevoke={onRevoke}
        />
      ))}
      {bot.skills.items.map(skill => (
        <Row
          key={skill.skillId}
          title={`技能：${skill.name}`}
          note="按这项做法工作"
          action="撤销"
          item={{ kind: 'skill', bot, skillId: skill.skillId, name: skill.name }}
          busy={busy}
          onRevoke={onRevoke}
        />
      ))}
      {empty && <p className="settings-note">没有授予任何权限</p>}
    </SettingsGroup>
  );
}

type PermissionsViewProps = {
  overview: PermissionOverview;
  busy?: string;
  /** The last revoke's outcome, read out politely; it stays on screen until the next one. */
  status: string;
  error: string;
  onRevoke: (item: Revoke) => void;
};

export function PermissionsView({ overview, busy, status, error, onRevoke }: PermissionsViewProps) {
  const { execution, local } = overview.computer;
  return (
    <>
      <p className="settings-note">{INTRO}{EFFECT}</p>
      <SettingsNotice className={status ? '' : 'visually-hidden'}>{status}</SettingsNotice>
      {error && <SettingsNotice error>{error}</SettingsNotice>}
      {overview.bots.map(bot => <BotGroup key={bot.botId} bot={bot} busy={busy} onRevoke={onRevoke}/>)}
      <SettingsGroup title="这台电脑" focusGroup={COMPUTER_GROUP}>
        {execution !== 'off' && local ? (
          <Row
            title={COMPUTER_TITLE}
            note={`${MODE_LABELS[execution]} · 对所有助手生效`}
            action="关闭"
            item={{ kind: 'computer' }}
            busy={busy}
            onRevoke={onRevoke}
          />
        ) : (
          <SettingsRow
            title={COMPUTER_TITLE}
            description={`${MODE_LABELS[execution]} · 对所有助手生效${execution !== 'off' ? ' · 请在电脑上修改' : ''}`}
          />
        )}
      </SettingsGroup>
    </>
  );
}

// A replacement account may have exactly the same resource ids. Legacy installs have revision zero.
export function connectorRevokePayload(connector: ConnectorGrantView, resource: string) {
  const expected = connector.resources;
  return { resources: expected.filter(id => id !== resource), expected, expectedConnectionRevision: connector.connectionRevision ?? 0 };
}

// Each revoke sends what this page last read, so a change made elsewhere is a 409.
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
  const payload = connectorRevokePayload(item.connector, item.resource);
  return api(`/api/bots/${bot.botId}/connectors/${item.connector.connectorId}`, payload, 'PUT');
}

// Connector and computer revokes reach running work at once, so they ask first and say how to grant again.
function confirmText(item: Revoke): { title: string; points: string[]; action: string } {
  if (item.kind === 'computer') {
    return {
      title: '关闭在这台电脑上执行命令？',
      points: ['所有助手都不能再在这台电脑上运行命令，正在等待确认的命令也不会执行。', '要重新开启，在设置 → 电脑操作里修改执行方式。'],
      action: '关闭',
    };
  }
  return {
    title: `${join(['撤销', describe(item)], ' ')}？`,
    points: ['立即生效：正在进行和以后的任务都不能再读取或向它发送。', '要再次授权，在助手详情 → 能力 → 连接里选择。'],
    action: '撤销',
  };
}

/** Settings → 权限. No props: it reads /api/permissions and revokes through each grant's own endpoint. */
export function PermissionsSettings() {
  const [overview, setOverview] = useState<PermissionOverview>();
  const [busy, setBusy] = useState<string>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<Revoke>();
  const [confirmError, setConfirmError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  // Where focus goes once the revoked row is gone: the row that took its place, else its group's heading.
  const focusNext = useRef<{ group: string; index: number } | undefined>(undefined);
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
  useEffect(() => {
    if (busy || !error) return;
    root.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [busy, error]);
  useEffect(() => {
    const target = focusNext.current;
    const group = target && root.current?.querySelector<HTMLElement>(`[data-group="${target.group}"]`);
    if (!target || !group || busy) return;
    focusNext.current = undefined;
    const rows = group.querySelectorAll<HTMLButtonElement>('button[data-revoke]');
    (rows[target.index] ?? rows[target.index - 1] ?? group.querySelector<HTMLElement>('h3'))?.focus();
  }, [overview, busy]);

  const run = async (item: Revoke) => {
    const key = revokeKey(item);
    const group = groupOf(item);
    const rows = [...(root.current?.querySelectorAll<HTMLButtonElement>(`[data-group="${group}"] button[data-revoke]`) ?? [])];
    setBusy(key);
    setStatus('');
    setError('');
    setConfirmError('');
    try {
      await send(item);
      if (item.kind === 'connector') marketChanged('connectors');
      if (item.kind === 'skill') marketChanged('skills');
      setStatus(`${item.kind === 'computer' ? '已关闭' : '已撤销'}：${describe(item)}`);
      setConfirming(undefined);
      focusNext.current = { group, index: Math.max(0, rows.findIndex(row => row.dataset.revoke === key)) };
    } catch (e) {
      const message = e instanceof Error ? e.message : '撤销失败，请重试';
      // A 409 means the page was stale: the dialog closes and the page shows the reason over the fresh overview.
      const stale = e instanceof ApiError && e.status === 409;
      if (confirmable(item) && !stale) {
        setConfirmError(message);
      } else {
        setConfirming(undefined);
        setError(stale && e.code === 'connector_revision_changed'
          ? '连接已更换，本次没有撤销。请核对当前账号和资料后再操作。'
          : message);
      }
    }
    await load();
    setBusy(undefined);
  };
  const onRevoke = (item: Revoke) => {
    if (confirmable(item)) {
      setConfirmError('');
      setConfirming(item);
    } else {
      void run(item);
    }
  };

  if (!overview) return <SettingsNotice error={Boolean(error)}>{error || '正在读取权限…'}</SettingsNotice>;
  const ask = confirming && confirmText(confirming);
  return (
    <div ref={root} className="permissions-settings">
      <PermissionsView overview={overview} busy={busy} status={status} error={error} onRevoke={onRevoke}/>
      {confirming && ask && (
        <ConfirmDialog
          title={ask.title}
          points={ask.points}
          confirmLabel={ask.action}
          busyLabel={`正在${ask.action}…`}
          busy={busy !== undefined}
          error={confirmError}
          onConfirm={() => void run(confirming)}
          onCancel={() => setConfirming(undefined)}
        />
      )}
    </div>
  );
}
