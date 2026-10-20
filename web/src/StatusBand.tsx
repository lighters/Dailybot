import { useEffect, useState } from 'react';
import type { BotDefinition, TaskRecord } from '../../src/contracts/domain';
import type { TaskStep } from '../../src/contracts/events';

const PROMPT_PREVIEW = 28;
const TICK_MS = 1000;

type StatusBandProps = {
  bot: BotDefinition;
  /** This chat's own tasks; the band keeps the queued and running ones, oldest first. */
  tasks: TaskRecord[];
  steps: Record<string, TaskStep[]>;
  cancellingTaskId?: string;
  onCancel: (taskId: string) => void;
  /** Fixed in tests; the band ticks on its own otherwise. */
  now?: Date;
};

function elapsed(from: string, now: Date): string {
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 1000));
  if (seconds < 60) return `已用 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `已用 ${minutes} 分 ${seconds % 60} 秒` : `已用 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

function preview(prompt: string): string {
  const flat = prompt.replace(/\s+/gu, ' ').trim();
  return flat.length > PROMPT_PREVIEW ? `${flat.slice(0, PROMPT_PREVIEW)}…` : flat;
}

/** The step a running task is on: the one still running, else the last one that finished. */
function currentStep(steps: TaskStep[] | undefined): string | undefined {
  return (steps?.find(step => step.status === 'running') ?? steps?.at(-1))?.label;
}

/**
 * Direction B (issue #4): what this assistant is working on, in one place above the input, one row per task, each with
 * its own stop button, so the state stays in view when the chat is scrolled and is never "the latest task" for all.
 */
export function StatusBand({ bot, tasks, steps, cancellingTaskId, onCancel, now: fixed }: StatusBandProps) {
  const active = tasks
    .filter(task => task.status === 'queued' || task.status === 'running')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const [ticked, setTicked] = useState(() => new Date());
  useEffect(() => {
    if (fixed || active.length === 0) return;
    const timer = window.setInterval(() => setTicked(new Date()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [fixed, active.length]);
  if (active.length === 0) return null;
  const now = fixed ?? ticked;
  return (
    <section className="status-band" aria-label="正在进行" aria-live="polite">
      {active.map(task => {
        const queued = task.status === 'queued';
        const step = currentStep(steps[task.taskId]);
        const cancelling = cancellingTaskId === task.taskId || Boolean(task.cancellationPending);
        return (
          <div className={queued ? 'status-band-row queued' : 'status-band-row'} key={task.taskId}>
            <span className="status-band-pulse" aria-hidden="true" />
            <div className="status-band-text">
              <strong>
                {bot.name} {queued ? '排队中' : '正在处理'}
                <span className="status-band-prompt">「{preview(task.prompt)}」</span>
              </strong>
              <small>
                {[queued ? '等前面的任务完成' : step, elapsed(task.createdAt, now), '关掉页面也会继续']
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
            <button
              type="button"
              className="inline-cancel-button"
              aria-label="停止这项任务"
              disabled={cancelling}
              onClick={() => onCancel(task.taskId)}
            >
              {cancelling ? '正在停止…' : '停止'}
            </button>
          </div>
        );
      })}
    </section>
  );
}
