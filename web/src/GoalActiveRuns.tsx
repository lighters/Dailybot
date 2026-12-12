import { useEffect, useRef, useState } from 'react';
import type { Goal, GoalActiveRun } from '../../src/contracts/goals';
import type { TaskRecord } from '../../src/contracts/domain';
import { api } from './api';
import { SettingsButton } from './SettingsButton';
import { shanghaiTime } from './shanghai-time';

type Receipt = Pick<TaskRecord, 'taskId' | 'botId' | 'goalAssignment' | 'status' | 'cancellationPending'>;
type Feedback = { taskId: string; text: string; problem?: boolean };
type Props = { goal: Goal; active?: GoalActiveRun[]; refresh: () => void; onOpenRun: (botId: string, taskId: string) => void };
const labels = { queued: '排队中', running: '运行中', stopping: '正在停止' };
const names = { manual: '手动运行', scheduled: '计划运行', mail: '邮件触发', revision: '文档修订' };

async function stopRun(goal: Goal, run: GoalActiveRun): Promise<Feedback> {
  const { taskId } = run;
  const path = `/api/tasks/${encodeURIComponent(taskId)}`;
  const label = `「${run.routine?.name ?? names[run.kind]}」${shanghaiTime(run.createdAt, true)}`;
  let result: Receipt | undefined;
  try {
    result = await api<Receipt>(`${path}/cancel`, {}, 'POST', AbortSignal.timeout?.(30_000));
  } catch {
    // A lost response is ambiguous. Only the host's current Task can tell whether this specific run stopped.
    result = await api<Receipt>(path, undefined, 'GET', AbortSignal.timeout?.(8_000)).catch(() => undefined);
  }
  if (!result || result.taskId !== taskId || result.botId !== goal.botId || result.goalAssignment?.goalId !== goal.goalId) {
    return { taskId, problem: true, text: `未能核实${label}的状态，请重新查看运行记录。` };
  }
  if (result.cancellationPending) return { taskId, problem: true, text: `${label}已收到停止请求，仍在等待执行结束。` };
  if (result.status === 'cancelled') return { taskId, text: `已停止${label}这次任务。计划设置保持不变。` };
  if (result.status === 'succeeded') return { taskId, text: `${label}在停止前已完成，结果已保留。` };
  if (result.status === 'failed') return { taskId, text: `${label}已经失败，可查看记录了解原因。` };
  return { taskId, problem: true, text: `${label}仍在执行，请重试停止。` };
}

/** Pausing a goal only affects future work. Stop one identified admission through the ordinary task cancellation path. */
export function GoalActiveRuns({ goal, active, refresh, onOpenRun }: Props) {
  const [armed, setArmed] = useState<string>();
  const inFlight = useRef(new Set<string>());
  const [busy, setBusy] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const mounted = useRef(false);
  const receipt = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function confirm(run: GoalActiveRun) {
    const { taskId } = run;
    if (inFlight.current.has(taskId)) return;
    inFlight.current.add(taskId);
    setBusy([...inFlight.current]);
    setArmed(undefined);
    setFeedback(previous => previous.filter(item => item.taskId !== taskId && active?.some(row => row.taskId === item.taskId)));
    const result = await stopRun(goal, run);
    inFlight.current.delete(taskId);
    if (!mounted.current) return;
    setBusy([...inFlight.current]);
    setFeedback(previous => [...previous, result]);
    refresh();
    requestAnimationFrame(() => receipt.current?.focus({ preventScroll: true }));
  }
  // A terminal receipt can arrive before the progress refresh removes its row.
  const settled = new Set(feedback.filter(item => !item.problem).map(item => item.taskId));
  const visible = active?.filter(run => !settled.has(run.taskId));
  if (!visible?.length && !feedback.length && !busy.length) return null;
  return (
    <section className="goal-active" aria-label="进行中的任务">
      {visible && visible.length > 0 && (
        <>
          <h3>尚未结束的任务 · {visible.length}</h3>
          <p className="details-caption">暂停或结束目标不会中断已接到的任务。停止本次也会停止它交办的工作，已经执行的操作会保留。</p>
          <div className="panel-card">
            {visible.map(run => {
              const asking = armed === run.taskId;
              const checking = busy.includes(run.taskId);
              const retry = run.status === 'stopping' || feedback.some(item => item.problem && item.taskId === run.taskId);
              return (
                <article className="panel-row goal-active-row" key={run.taskId} data-task-id={run.taskId}
                  aria-label={`${run.routine?.name ?? names[run.kind]} · ${shanghaiTime(run.createdAt, true)}`}>
                  <div className="panel-row-main">
                    <span className="panel-row-title">{run.routine?.name ?? '文档修订'}</span>
                    <small>{names[run.kind]} · {labels[run.status]}{!run.live && ' · 模拟运行'}</small>
                    <small>{shanghaiTime(run.createdAt, true)} · 目标第 {run.goalRevision} 版</small>
                  </div>
                  <div className="goal-stop">
                    {asking
                      ? <SettingsButton onClick={() => setArmed(undefined)}>取消</SettingsButton>
                      : <SettingsButton onClick={() => onOpenRun(goal.botId, run.taskId)}>查看记录</SettingsButton>}
                    <SettingsButton
                      type="button" className={asking ? 'danger' : undefined}
                      disabled={checking}
                      onClick={() => {
                        if (asking) void confirm(run);
                        else setArmed(run.taskId);
                      }}
                    >
                      {checking ? '正在核对…' : asking ? '确认停止' : retry ? '重试停止' : '停止本次'}
                    </SettingsButton>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
      {busy.length > 0 && <p className="details-caption" role="status">正在核对停止结果…</p>}
      {feedback.map((item, index) => {
        const changed = item.problem && active && !active.some(run => run.taskId === item.taskId);
        const problem = item.problem && !changed;
        return (
          <p key={item.taskId} ref={index === feedback.length - 1 ? receipt : undefined} tabIndex={-1}
            className={problem ? 'error' : 'details-caption'} role={problem ? 'alert' : 'status'}>
            {changed ? '任务状态已更新，请查看运行记录。' : item.text}
          </p>
        );
      })}
    </section>
  );
}
