import { useEffect, useState } from 'react';
import type { AppSource } from '../../src/contracts/app-source';
import type { IssueBlock, IssueProbe, IssueWatch, IssueWatchStatus } from '../../src/contracts/issue-watch';
import { api } from './api';
import type { RepairSource } from './app-read';
import { connectorUsable, loadCatalog } from './connector-catalog';
import { issueChangeLabel, issueStateLabel } from './issue-watch';
import { marketChanged, useMarketRevision } from './market-changes';
import { SettingsButton } from './SettingsButton';
import { shanghaiTime } from './shanghai-time';

type RecoveryPlan = {
  id: string; name: string; revision?: number; lastError?: string; appSource?: AppSource; inheritedAppSource?: true;
  issueBlock?: IssueBlock; issueWatch?: IssueWatch; issueWatchStatus?: IssueWatchStatus;
};
type Grant = { account?: string; revision?: number; warning?: string };

/** Catalog lookup is local. Only the explicit trial button reads the issue, never another grant. */
export function IssueRecovery({ botId, plan, disabled, onRepair, onRefresh, onEdit }: {
  botId: string; plan: RecoveryPlan; disabled: boolean; onRepair?: RepairSource; onRefresh: () => void; onEdit?: () => void;
}) {
  const { appSource, issueBlock, issueWatch, issueWatchStatus: last } = plan;
  const [grant, setGrant] = useState<Grant>();
  const [probe, setProbe] = useState<IssueProbe>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const catalog = useMarketRevision('source');
  const repo = appSource?.resource;
  useEffect(() => {
    let live = true;
    setGrant(undefined);
    setProbe(undefined);
    void loadCatalog(botId).then(({ connectors, grants }) => {
      if (!live) return;
      const entry = connectors.find(item => item.id === 'gitee');
      if (!entry?.install || !connectorUsable(entry)) {
        setGrant({ warning: '请先重新连接原 Gitee 账号。' });
      } else if (!repo || !grants.gitee?.resources.includes(repo)) {
        setGrant({ warning: '这个助手没有原仓库的授权，请先检查账号和授权。' });
      } else {
        setGrant({ account: entry.install.account.login, revision: entry.install.revision });
      }
    }, () => { if (live) setGrant({ warning: '暂时无法核对授权，请重新检查连接。' }); });
    return () => { live = false; };
  }, [botId, repo, catalog]);

  if (!appSource || !issueBlock || !issueWatch) return null;
  const replaced = grant?.revision !== undefined && grant.revision !== appSource.revision;
  const locked = replaced && plan.inheritedAppSource;
  const target = { blockId: issueBlock.id, expectedRevision: plan.revision ?? 1 };
  const path = `/api/bots/${botId}/routines/${plan.id}/issue-watch/recover`;
  async function proceed() {
    if (busy || disabled || locked || grant?.revision === undefined) return;
    setBusy(true);
    setError('');
    try {
      if (probe) {
        await api(path, { ...target, probeId: probe.probeId });
        onRefresh();
      } else {
        const selection = replaced ? { appSource: { ...appSource, revision: grant.revision } } : {};
        setProbe(await api<IssueProbe>(path, { ...target, ...selection }));
      }
    } catch (reason) {
      setProbe(undefined);
      setError((reason as Error).message);
      marketChanged('source');
      onRefresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="issue-recovery" aria-label="恢复 Gitee 计划">
      <div className="issue-recovery-heading">
        <h3>{plan.name}</h3>
        {onEdit && <SettingsButton disabled={busy || disabled} onClick={onEdit}>编辑计划</SettingsButton>}
      </div>
      <bdi>Gitee · {repo} #{issueWatch.number}</bdi>
      {!probe && <p className="panel-row-warning">暂停原因 · {plan.lastError}</p>}
      <div className="issue-check">
        {last ? <>
          <span>上次成功核对 · {shanghaiTime(last.checkedAt)} · {issueStateLabel(last.state)}</span>
          <strong>恢复时对比 · {issueStateLabel(last.baseline)}</strong>
        </> : <span>尚未成功核对。试读后需确认首次比较起点。</span>}
        <span>确认恢复后会补查当前状态。暂停期间的短暂变化无法还原。</span>
      </div>
      <div role="status">
        {!grant ? '正在核对本机授权…' : grant.warning ? grant.warning : <>
          当前账号 · <bdi>{grant.account}</bdi>
          {locked ? <p>来源成果已限定原连接。请编辑计划，核对来源和资料范围。</p>
            : replaced && !probe && <p>连接已变更。请核对账号，再重新选择上方仓库。</p>}
        </>}
      </div>
      {probe && <div role="status" className="issue-check">
        <strong>试读成功 · {probe.state === probe.baseline ? issueStateLabel(probe.state)
          : issueChangeLabel({ ...issueWatch, from: probe.baseline, to: probe.state })} · {shanghaiTime(probe.checkedAt)}</strong>
        {probe.resetBaseline ? '请确认将此状态作为新的比较起点。之前的状态不参与比较。'
          : probe.state === probe.baseline ? '状态未变。恢复后会继续按计划核对。' : '状态已变。恢复时会再次核对，仍有变化才运行。'}
      </div>}
      {error && <p role="alert">{error}</p>}
      <div className="issue-recovery-actions">
        {onRepair && <SettingsButton disabled={busy || disabled} onClick={() => {
          setProbe(undefined);
          setError('');
          onRepair(appSource);
        }}>检查原连接</SettingsButton>}
        {grant?.revision !== undefined && !locked &&
          <SettingsButton className="primary" busy={busy} disabled={disabled} onClick={() => void proceed()}>
            {probe ? probe.resetBaseline ? '确认新起点并恢复' : '确认恢复计划'
              : replaced ? '重新选择原仓库并试读' : '试读原 Issue'}
          </SettingsButton>}
      </div>
    </section>
  );
}
