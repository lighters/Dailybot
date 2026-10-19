import { useEffect, useState } from 'react';
import { api } from './api';
import { COMMAND_STATUS_LABELS } from './CommandCard';
import { ComputerSettingsView, useComputer, type ComputerData } from './ComputerSettings';

const MODE_STATE = { always: '可执行 · 始终允许', ask: '可执行 · 每次询问' } as const;
const OFF_NOTE = '本机执行已关闭，可在设置 → 电脑中打开';
const PREVIEW_LENGTH = 80;

export type ComputerStatusViewProps = {
  data: ComputerData;
  onStop: (id: string) => Promise<void>;
};

/** What the Computer tab can truthfully say: the mode, the command running now, and the latest audit rows. */
export function ComputerStatusView({ data, onStop }: ComputerStatusViewProps) {
  return (
    <div className="computer-status">
      <p className="details-connection">{data.execution === 'off' ? OFF_NOTE : MODE_STATE[data.execution]}</p>
      {data.running && (
        <div className="computer-running">
          <strong>正在运行</strong>
          <code>{data.running.command.slice(0, PREVIEW_LENGTH)}</code>
          {data.local && <button onClick={() => void onStop(data.running!.id)}>停止</button>}
        </div>
      )}
      {data.pending > 0 && <p className="details-caption">{data.pending} 条命令等待确认</p>}
      {data.recent.length > 0 && (
        <ul className="computer-recent" aria-label="最近的命令">
          {data.recent.map(run => (
            <li key={run.id}>
              <code>{run.command.slice(0, PREVIEW_LENGTH)}</code>
              <span>{COMMAND_STATUS_LABELS[run.status]}{run.exitCode !== undefined ? ` · 退出码 ${run.exitCode}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const PANEL_REFRESH_MS = 2_000;

/**
 * The Details → Computer tab. Until the Settings window lands, the settings rows live here too, so the
 * execution mode can be changed somewhere real.
 */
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
  if (!data) return <p className="details-caption">{error || '正在读取本机执行状态…'}</p>;
  return (
    <>
      <ComputerStatusView
        data={data}
        onStop={id => perform(() => api(`/api/computer/commands/${encodeURIComponent(id)}/stop`, {}))}
      />
      <ComputerSettingsView data={data} onChange={patch => perform(() => api('/api/computer/settings', patch, 'PUT'))} />
      {actionError && <p className="details-caption" role="alert">{actionError}</p>}
    </>
  );
}
