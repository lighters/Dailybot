import { useCallback, useEffect, useState } from 'react';
import type { CommandRun } from '../../src/computer/commands.js';
import {
  COMMAND_TIMEOUT_MAX_MINUTES,
  COMMAND_TIMEOUT_MIN_MINUTES,
  type ComputerSettings as Settings,
  type ExecutionMode,
} from '../../src/computer/settings.js';
import { api } from './api';
import { AlwaysAllowPrompt } from './CommandCard';

export type ComputerData = Settings & {
  hostname: string;
  local: boolean;
  running?: CommandRun;
  pending: number;
  recent: CommandRun[];
};

export const MODE_LABELS: Record<ExecutionMode, string> = { always: '始终允许', ask: '每次询问', off: '关闭' };

export function useComputer() {
  const [data, setData] = useState<ComputerData>();
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      setData(await api<ComputerData>('/api/computer'));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取电脑设置');
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { data, error, refresh };
}

type ComputerSettingsViewProps = {
  data: ComputerData;
  onChange: (patch: Partial<Settings>) => Promise<void>;
};

export function ComputerSettingsView({ data, onChange }: ComputerSettingsViewProps) {
  const [timeout, setTimeoutValue] = useState(String(data.commandTimeoutMinutes));
  useEffect(() => setTimeoutValue(String(data.commandTimeoutMinutes)), [data.commandTimeoutMinutes]);
  const [confirmingAlways, setConfirmingAlways] = useState(false);
  const disabled = !data.local;
  const changeMode = (mode: ExecutionMode) => {
    setConfirmingAlways(mode === 'always');
    if (mode !== 'always') void onChange({ execution: mode });
  };
  const saveTimeout = () => {
    const minutes = Number(timeout);
    if (Number.isInteger(minutes) && minutes >= COMMAND_TIMEOUT_MIN_MINUTES && minutes <= COMMAND_TIMEOUT_MAX_MINUTES) {
      if (minutes !== data.commandTimeoutMinutes) void onChange({ commandTimeoutMinutes: minutes });
    } else {
      setTimeoutValue(String(data.commandTimeoutMinutes));
    }
  };

  return (
    <section className="settings-group">
      <h3>这台电脑</h3>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text"><strong>你的电脑</strong><small>{data.hostname}</small></div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <strong>在这台电脑上执行</strong>
            <small>允许 Bot 在你的电脑上运行命令。每条命令都会记录在工作记录里。</small>
          </div>
          <div className="settings-row-control">
            <select
              className="computer-select"
              aria-label="在这台电脑上执行"
              value={confirmingAlways ? 'always' : data.execution}
              disabled={disabled}
              onChange={event => changeMode(event.target.value as ExecutionMode)}
            >
              {(Object.keys(MODE_LABELS) as ExecutionMode[]).map(mode => (
                <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <strong>命令超时（分钟）</strong>
            <small>超过这个时间仍未结束的命令会被停止（1–30 分钟）。</small>
          </div>
          <div className="settings-row-control">
            <input
              aria-label="命令超时（分钟）"
              type="number"
              min={COMMAND_TIMEOUT_MIN_MINUTES}
              max={COMMAND_TIMEOUT_MAX_MINUTES}
              value={timeout}
              disabled={disabled}
              onChange={event => setTimeoutValue(event.target.value)}
              onBlur={saveTimeout}
            />
          </div>
        </div>
      </div>
      {confirmingAlways && (
        <AlwaysAllowPrompt
          onConfirm={() => {
            setConfirmingAlways(false);
            void onChange({ execution: 'always' });
          }}
          onCancel={() => setConfirmingAlways(false)}
        />
      )}
      {disabled && <p className="computer-settings-note">请在电脑上修改</p>}
    </section>
  );
}

/** Settings → 电脑. No props: it reads and writes /api/computer itself. */
export function ComputerSettings() {
  const { data, error, refresh } = useComputer();
  const [saveError, setSaveError] = useState('');
  const onChange = async (patch: Partial<Settings>) => {
    try {
      await api('/api/computer/settings', patch, 'PUT');
      setSaveError('');
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : '保存失败，请重试');
    }
    await refresh();
  };
  if (!data) return <p className="computer-settings-note" role="status">{error || '正在读取电脑设置…'}</p>;
  return (
    <>
      <ComputerSettingsView data={data} onChange={onChange} />
      {saveError && <p className="computer-settings-note" role="alert">{saveError}</p>}
    </>
  );
}
