import { useEffect, useState } from 'react';
import type { AppSource } from '../../src/contracts/app-source';
import { appName, connectorUsable, grantTitle, loadCatalog } from './connector-catalog';
import { Icon } from './icons';
import { useMarketRevision } from './market-changes';
import './app-source.css';

type Props = {
  botId: string;
  source: AppSource | null;
  disabled: boolean;
  onChoose: (trigger: HTMLButtonElement) => void;
  onSchedule?: () => void;
  onClear: () => void;
};

/** A reload restores IDs only. Resolve the name locally without contacting the provider or trusting a past title. */
export function AppSourceChip({ botId, source, disabled, onChoose, onClear, onSchedule }: Props) {
  const [label, setLabel] = useState<string>();
  const [warning, setWarning] = useState('');
  const revision = useMarketRevision('source');
  useEffect(() => {
    if (!source) return;
    setLabel(undefined);
    setWarning('');
    let active = true;
    void loadCatalog(botId).then(({ connectors, grants }) => {
      if (!active) return;
      const entry = connectors.find(item => item.id === source.connectorId);
      const grant = grants[source.connectorId];
      if (!entry || !connectorUsable(entry) || entry.install?.revision !== source.revision
        || !grant?.resources.includes(source.resource)) {
        setWarning('应用授权已变化，请重新选择');
        return;
      }
      setLabel(`${appName(entry)} · ${grantTitle(grant.titles, source.resource)}`);
    }, () => {
      if (active) setWarning('暂时无法核对应用资料');
    });
    return () => { active = false; };
  }, [botId, source, revision]);
  const message = source ? warning : '无法恢复上次选择，请重新选择';
  return (
    <div className="app-source-chip" role="group" aria-label="本次应用访问">
      <Icon name="link" />
      <div className="app-source-label" role="status">
        {message || <>本次只读 · <bdi title={label}>{label ?? '正在核对应用资料…'}</bdi></>}
      </div>
      {onSchedule && label && !message &&
        <button type="button" onClick={onSchedule} disabled={disabled}>设为计划</button>}
      <button type="button" onClick={e => onChoose(e.currentTarget)} disabled={disabled}>更换</button>
      <button type="button" onClick={onClear} disabled={disabled} title="取消本次限定，恢复助手原有的应用权限">恢复常规权限</button>
    </div>
  );
}
