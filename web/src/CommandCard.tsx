import { useEffect, useState } from 'react';
import type { CommandRun, CommandStatus } from '../../src/computer/commands.js';
import type { CommandDecision } from '../../src/computer/capability.js';
import { api } from './api';

export const COMMAND_STATUS_LABELS: Record<CommandStatus, string> = {
  pending_approval: '等待确认',
  approved: '排队中',
  running: '运行中',
  succeeded: '完成',
  failed: '失败',
  timed_out: '超时',
  cancelled: '已取消',
  outcome_unknown: '结果未知',
  denied: '已拒绝',
  expired: '已过期',
};
const ALWAYS_ALLOW_WARNING =
  '始终允许后，Bot 的命令会直接运行。Bot 读到的网页或文件里如果藏有指令，也可能被直接执行。' +
  '高风险命令仍会先询问你，可以随时改回。';
const UNKNOWN_NOTE = '宿主在命令运行期间中断，命令可能已部分执行。';
const REFRESH_MS = 1_000;
const LIVE: readonly CommandStatus[] = ['approved', 'running'];

type CommandCardProps = {
  command: CommandRun;
  botName: string;
  local: boolean;
  onDecide: (id: string, decision: CommandDecision) => Promise<void>;
  onStop: (id: string) => Promise<void>;
};

/**
 * Asked in the page: wry 0.57 (the Tauri webview) implements no JS confirm panel, so window.confirm cannot be relied on.
 */
export function AlwaysAllowPrompt({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="always-allow-prompt" role="alertdialog" aria-label="确认始终允许">
      <p>{ALWAYS_ALLOW_WARNING}</p>
      <div className="command-card-actions">
        <button className="command-primary" onClick={onConfirm}>确认始终允许</button>
        <button onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}

function minutesLeft(expiresAt: string): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - Date.now()) / 60_000));
}

export function CommandCard({ command: initial, botName, local, onDecide, onStop }: CommandCardProps) {
  const [command, setCommand] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmingAlways, setConfirmingAlways] = useState(false);
  useEffect(() => setCommand(initial), [initial]);
  useEffect(() => {
    if (!LIVE.includes(command.status)) return;
    const timer = window.setInterval(() => {
      void api<CommandRun>(`/api/computer/commands/${command.id}`).then(setCommand).catch(() => {});
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [command.id, command.status]);

  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };
  const decide = (decision: CommandDecision) => {
    setConfirmingAlways(false);
    void act(() => onDecide(command.id, decision));
  };
  const pending = command.status === 'pending_approval';
  const lines = command.command.split('\n').length;
  const finished = !pending && !LIVE.includes(command.status);
  const refusedByHost = command.status === 'denied' && command.decidedBy === 'auto';

  return (
    <section className={`command-card status-${command.status}`} aria-label="命令确认">
      <header className="command-card-header">
        <strong>{botName} 想在你的电脑上运行命令</strong>
        <span className="command-card-status">{COMMAND_STATUS_LABELS[command.status]}</span>
      </header>
      <p className="command-card-reason">{command.reason}</p>
      {/* A card waiting for approval never scrolls or clips: the person must see every line they approve. */}
      <pre className={pending ? 'command-card-command full' : 'command-card-command'}><code>{command.command}</code></pre>
      {pending && lines > 1 && <p className="command-card-flag">命令共 {lines} 行，请检查每一行</p>}
      <p className="command-card-meta">工作目录：{command.cwd}</p>
      {command.flagged && (
        <p className="command-card-flag">{refusedByHost ? '已拒绝：' : '需要你确认：'}{command.flagged}</p>
      )}
      {pending && command.expiresAt && (
        <p className="command-card-meta">{minutesLeft(command.expiresAt)} 分钟内未确认将过期，命令不会运行。</p>
      )}
      {pending &&
        (local ? (
          <div className="command-card-actions">
            <button className="command-primary" disabled={busy} onClick={() => decide('allow_once')}>允许一次</button>
            <button disabled={busy} onClick={() => setConfirmingAlways(true)}>始终允许</button>
            <button disabled={busy} onClick={() => decide('deny')}>拒绝</button>
            <button className="command-quiet" disabled={busy} onClick={() => decide('never')}>以后都不允许</button>
          </div>
        ) : (
          <p className="command-card-meta">请在电脑上确认</p>
        ))}
      {pending && local && confirmingAlways && (
        <AlwaysAllowPrompt onConfirm={() => decide('always')} onCancel={() => setConfirmingAlways(false)} />
      )}
      {command.status === 'running' && local && (
        <div className="command-card-actions">
          <button disabled={busy} onClick={() => void act(() => onStop(command.id))}>停止</button>
        </div>
      )}
      {command.status === 'outcome_unknown' && <p className="command-card-flag">{UNKNOWN_NOTE}</p>}
      {command.output && (LIVE.includes(command.status) ? (
        <pre className="command-card-output">{command.output}</pre>
      ) : (
        <details className="command-card-details">
          <summary>查看输出{command.outputTruncated ? '（仅保留末尾）' : ''}</summary>
          <pre className="command-card-output">{command.output}</pre>
        </details>
      ))}
      {finished && command.exitCode !== undefined && <p className="command-card-meta">退出码 {command.exitCode}</p>}
      {error && <p className="command-card-flag" role="alert">{error}</p>}
    </section>
  );
}
