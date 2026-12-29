import { useEffect, useState } from 'react';
import type { AppSource, AppSourceReceipt } from '../../src/contracts/app-source';
import { appName, connectorUsable, grantTitle, loadCatalog } from './connector-catalog';
import { Icon } from './icons';
import { useMarketRevision } from './market-changes';
import type { RepairSource } from './app-read';

type Props = {
  botId: string;
  source: AppSource | null;
  disabled: boolean;
  locked?: boolean;
  scheduleLabel?: string;
  onChoose: (trigger: HTMLButtonElement) => void;
  onSchedule?: () => void;
  onClear: () => void;
  onRepair?: RepairSource;
};

/** A reload restores IDs only. Resolve the name locally without contacting the provider or trusting a past title. */
export function AppSourceChip({ botId, source, disabled, locked, onChoose, onClear, onSchedule, scheduleLabel, onRepair }: Props) {
  const [label, setLabel] = useState<string>();
  const [warning, setWarning] = useState('');
  const revision = useMarketRevision('source');
  const { connectorId, revision: expected, resource } = source ?? {};
  useEffect(() => {
    if (!connectorId || !resource) return;
    setLabel(undefined);
    setWarning('');
    let active = true;
    void loadCatalog(botId).then(({ connectors, grants }) => {
      if (!active) return;
      const entry = connectors.find(item => item.id === connectorId);
      const grant = grants[connectorId];
      if (!entry || !connectorUsable(entry) || entry.install?.revision !== expected
        || !grant?.resources.includes(resource)) {
        const expired = entry?.install?.status === 'needs_reauth';
        const name = entry && entry.install?.revision === expected ? appName(entry)
          : connectorId === 'feishu' ? '飞书 / Lark' : entry?.name ?? '应用';
        setWarning(`${name} · ` + (expired ? '连接已失效，请重新连接原账号'
          : locked ? '原资料授权已变化，请恢复原授权或退出改稿' : '应用授权已变化，请重新选择'));
        return;
      }
      setLabel(`${appName(entry)} · ${grantTitle(grant.titles, resource)}`);
    }, () => {
      if (active) setWarning('暂时无法核对应用资料');
    });
    return () => { active = false; };
  }, [botId, connectorId, expected, resource, locked, revision]);
  const message = source ? warning : '无法恢复上次选择，请重新选择';
  return (
    <div className="app-source-chip" role="group" aria-label="本次应用访问">
      <Icon name="link" />
      <div className="app-source-label" role="status">
        {message || <>{locked ? '改稿沿用只读' : '本次只读'} · <bdi title={label}>{label ?? '正在核对应用资料…'}</bdi></>}
      </div>
      {onSchedule && label && !message &&
        <button type="button" onClick={onSchedule} disabled={disabled}>{scheduleLabel ?? '设为计划'}</button>}
      {source && message && onRepair && ['gitee', 'feishu', 'wecom'].includes(source.connectorId) &&
        <button type="button" disabled={disabled} onClick={() => onRepair(source)}>检查授权</button>}
      {!locked && <>
        <button type="button" onClick={e => onChoose(e.currentTarget)} disabled={disabled}>更换</button>
        <button type="button" onClick={onClear} disabled={disabled} title="取消本次限定，恢复助手原有的应用权限">恢复常规权限</button>
      </>}
    </div>
  );
}

export function PriorAppSource({ source, receipt, conflict, disabled, onChoose }: {
  source: AppSource; receipt?: AppSourceReceipt; conflict: boolean; disabled: boolean; onChoose: () => void;
}) {
  const label = receipt ? `${receipt.service} · ${receipt.title}` : source.resource;
  return (
    <div className="app-source-chip prior-source" role={conflict ? 'alert' : 'group'} aria-label="原任务资料">
      <Icon name="link" />
      <div className="app-source-label">
        {conflict ? '改稿只能沿用原资料' : '本次使用常规权限。上次只读'} · <bdi title={label}>{label}</bdi>
      </div>
      <button type="button" onClick={onChoose} disabled={disabled}>{conflict ? '沿用原资料' : '沿用只读'}</button>
    </div>
  );
}
