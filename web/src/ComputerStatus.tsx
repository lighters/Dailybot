import { useEffect, useState } from 'react';
import { api } from './api';
import { COMMAND_STATUS_LABELS } from './CommandCard';
import { useComputer, type ComputerData } from './ComputerSettings';

const MODE_STATE = { always: '可执行 · 始终允许', ask: '可执行 · 每次询问' } as const;
const OFF_NOTE = '本机执行已关闭，可在设置 → 电脑中打开';
/** Plans run on this Mac's host (R5-07); said wherever plans or this computer are shown. */
export const WHEN_MAC_IS_AWAY = '电脑睡眠、关机或 Dailybot 没在运行时不会执行，恢复后错过的只补跑一次。';
const PREVIEW_LENGTH = 80;

type ComputerStatusViewProps = {
  data: ComputerData;
  onStop: (id: string) => Promise<void>;
};

/** What the Computer tab can truthfully say: the mode, the command running now, and the latest audit rows. */
export function ComputerStatusView({ data, onStop }: ComputerStatusViewProps) {
  return (
    <>
    <div className="panel-card computer-status">
      <div className="panel-row">
        <span className="panel-row-title">本机执行</span>
        <small>{data.execution === 'off' ? OFF_NOTE : MODE_STATE[data.execution]}</small>
      </div>
      {data.running && (
        <div className="panel-row computer-running">
          <span className="panel-row-main">
            <span className="panel-row-title">正在运行</span>
            <code>{data.running.command.slice(0, PREVIEW_LENGTH)}</code>
          </span>
          {data.local && <button onClick={() => void onStop(data.running!.id)}>停止</button>}
        </div>
      )}
      {data.pending > 0 && (
        <div className="panel-row">
          <small className="panel-row-warning">{data.pending} 条命令等待确认</small>
        </div>
      )}
      {data.recent.map(run => (
        <div className="panel-row" key={run.id}>
          <span className="panel-row-main">
            <code>{run.command.slice(0, PREVIEW_LENGTH)}</code>
            <small>{COMMAND_STATUS_LABELS[run.status]}{run.exitCode !== undefined ? ` · 退出码 ${run.exitCode}` : ''}</small>
          </span>
        </div>
      ))}
      <a className="panel-row panel-link" href="#settings/computer">
        <span className="panel-row-title">执行设置</span>
        <span aria-hidden="true">›</span>
      </a>
    </div>
    {/* Outside the card: plans do not need command execution, so this must not read as part of its state. */}
    <p className="panel-caption">计划在这台电脑上的 Dailybot 执行，不需要本机执行权限。{WHEN_MAC_IS_AWAY}</p>
    </>
  );
}

const PANEL_REFRESH_MS = 2_000;

/** The execution part of Details → Computer: what is true now, with the settings one link away. */
export function ComputerPanel() {
  const { data, error, refresh } = useComputer();
  const [actionError, setActionError] = useState('');
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, PANEL_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const perform = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setActionError('');
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '操作失败，请重试');
    }
    await refresh();
  };
  if (!data) return <p className="panel-caption">{error || '正在读取本机执行状态…'}</p>;
  return (
    <>
      <ComputerStatusView
        data={data}
        onStop={id => perform(() => api(`/api/computer/commands/${encodeURIComponent(id)}/stop`, {}))}
      />
      {actionError && <p className="panel-caption" role="alert">{actionError}</p>}
    </>
  );
}
