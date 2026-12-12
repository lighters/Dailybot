import { createElement } from 'react';
import type { TaskRecord } from '../../src/contracts/domain';
import { shanghaiTime } from './shanghai-time';
import { issueChangeLabel } from './issue-watch';
export type PresentedTask = TaskRecord & {
  routineExecution?: { routineId: string; routineName: string; scheduledAt: string; revision: number; manual?: true };
  recoveredAt?: string;
  replyStatus?: 'retrying' | 'succeeded' | 'failed';
  replyRetryOf?: string;
  replyRetryTaskId?: string;
  modelFailure?: { kind: 'network' | 'budget' | 'timeout' | 'provider' | 'interrupted'; code?: string; stage?: string };
};
type OutcomeTask = Pick<PresentedTask,
  'status' | 'phase' | 'origin' | 'routineResult' | 'replyStatus' | 'replyRetryOf' | 'replyRetryTaskId' |
  'routineExecution' | 'recoveredAt' | 'recoveryRetry' | 'cancellationPending'
>;

export function recoveryStatusText(task: Pick<TaskRecord, 'status' | 'recoveryRetry'>): string | undefined {
  if ((task.status !== 'queued' && task.status !== 'running') || !task.recoveryRetry) return undefined;
  const { stage, nextAttemptAt } = task.recoveryRetry;
  const state = stage === 'projection' ? '执行结果已保存，等待同步到聊天' : '等待恢复执行';
  return `${state} · 下次尝试 ${shanghaiTime(nextAttemptAt, true)}（上海时间）`;
}

export function taskOutcome(task: OutcomeTask) {
  const recovery = recoveryStatusText(task);
  const operationSaved = Boolean(task.routineResult && !task.replyRetryOf);
  const scheduled = task.origin === 'routine' || Boolean(task.routineExecution);
  if (scheduled && task.cancellationPending) {
    return { operationSaved, reply: 'retrying' as const, replyLabel: '正在停止', recovery: undefined, canRetry: false };
  }
  const reply =
    task.replyStatus ??
    (task.status === 'succeeded' ? 'succeeded' : task.status === 'failed' || task.status === 'cancelled' ? 'failed' : 'retrying');
  const replyLabel =
    reply === 'succeeded'
      ? '已回复'
      : reply === 'failed'
        ? '聊天回复失败'
        : task.replyRetryTaskId || task.replyRetryOf
          ? '聊天回复重试中'
          : '聊天回复生成中';
  const scheduledLabel =
    ['queued', 'running'].includes(task.status) && /等待恢复/.test(task.phase)
      ? '等待恢复执行'
      : task.recoveredAt && task.status === 'running'
        ? '恢复执行中'
        : task.recoveredAt && task.status === 'queued'
          ? '等待恢复执行'
          : { queued: '等待执行', running: '执行中', succeeded: '执行完成 · 结果已保存', failed: '执行失败', cancelled: '已取消' }[
              task.status
            ];
  const ordinary = { queued: '等待执行', running: '进行中', succeeded: '已回复', failed: '回复失败', cancelled: '已取消' }[task.status];
  return {
    operationSaved,
    reply,
    replyLabel: task.routineResult && (!recovery || task.replyStatus === 'failed' || task.replyStatus === 'succeeded')
      ? replyLabel : recovery ?? (scheduled ? scheduledLabel : ordinary),
    recovery,
    canRetry: !recovery && operationSaved && reply === 'failed',
  };
}
const FREE_MODEL_STATE = /^(今日免费额度已用完|免费模型暂时暂停)，可连接自己的模型$/u;
export function friendlyTaskError(task: PresentedTask): string | undefined {
  if (recoveryStatusText(task) || taskOutcome(task).reply !== 'failed') return undefined;
  const kind = task.modelFailure?.kind;
  const raw = task.error ?? '';
  // The host's free-model states already read well and name the next step; matched whole so no provider text leaks.
  if (kind !== 'budget' && FREE_MODEL_STATE.test(raw)) return raw;
  if (kind === 'budget' || /budget|预算|请求上限|额度/.test(raw)) return '请求预算已用完。调整预算后可重试聊天回复。';
  if (kind === 'timeout' || /timeout|timed out|超时/i.test(raw)) return '模型回复超时，请稍后重试。';
  if (kind === 'network' || /network|ECONN|fetch failed|socket|网络/i.test(raw)) return '模型连接暂时中断，请稍后重试。';
  if (kind === 'interrupted') return '聊天回复被中断，可以重新生成。';
  if (/所有可用模型/.test(raw)) return '已连接的模型都没能完成这次回复，请检查模型连接。';
  if (task.status === 'cancelled') return '聊天回复已取消。';
  return '模型暂时未能完成回复，请稍后重试。';
}
export function TaskOutcome({ task }: { task: OutcomeTask }) {
  const outcome = taskOutcome(task);
  return createElement(
    'span',
    { className: 'task-outcome' },
    outcome.operationSaved && createElement('span', { className: 'operation-saved' }, '计划操作已保存'),
    createElement('span', { className: `reply-state ${outcome.reply}` }, outcome.replyLabel),
    outcome.recovery && outcome.replyLabel !== outcome.recovery &&
      createElement('span', { className: 'reply-state retrying' }, outcome.recovery),
  );
}

export function taskDisplayPrompt(task: PresentedTask): string {
  if (task.messageRecalledAt) return '（消息已撤回）';
  return task.replyRetryOf ? '补充已保存计划的确认回复' : task.prompt;
}

export function scheduledExecutionLabel(task: PresentedTask): string | undefined {
  if (task.origin !== 'routine' && !task.routineExecution) return undefined;
  const name = task.routineExecution?.routineName ?? '例行任务';
  return task.routineExecution?.manual ? `手动运行 · ${name}` : `定时任务 · ${name}`;
}

export function RoutineExecution({ task, showLabel = true }: { task: PresentedTask; showLabel?: boolean }) {
  const execution = task.routineExecution;
  const label = scheduledExecutionLabel(task);
  if (!label) return null;
  return createElement(
    'span',
    { className: 'routine-execution' },
    showLabel && createElement('strong', null, label),
    execution?.issueChange && !task.messageRecalledAt &&
      createElement('span', { className: 'routine-issue-change' }, issueChangeLabel(execution.issueChange)),
    execution &&
      createElement(
        'time',
        { dateTime: execution.scheduledAt },
        `${execution.manual ? '运行于' : '计划执行'} ${shanghaiTime(execution.scheduledAt)} · 上海时间`,
      ),
    task.recoveredAt && createElement('span', { className: 'routine-recovered' }, '重启后已恢复'),
  );
}
export function routineRunLabel(
  routine: { paused: boolean; schedule?: { kind: string }; lastTaskId?: string; lastError?: string; trigger?: object },
  task?: PresentedTask,
): string {
  // A mail-triggered plan keeps an inert one-time schedule (src/bots/workspace.ts); it is not a one-time plan.
  if (routine.schedule?.kind === 'once' && !routine.trigger && task) {
    if (task.cancellationPending) return '正在停止';
    if (task.status === 'succeeded') return '已完成';
    if (task.status === 'failed') return '本次执行失败';
    if (task.status === 'cancelled') return '本次已取消';
    return task.status === 'queued'
      ? '等待本次执行'
      : /等待恢复/.test(task.phase)
        ? '等待恢复执行'
        : task.recoveredAt
          ? '恢复执行中'
          : '本次执行中';
  }
  if (/budget|预算|额度|请求上限|今日真实|每日真实/i.test(routine.lastError ?? '')) return '等待可用预算';
  return routine.paused ? '已暂停' : '';
}
