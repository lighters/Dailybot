import { TaskArtifacts } from './TaskArtifacts';
import { ModelUsageBadge } from './ModelUsage';
import type { TaskRecord } from '../../src/contracts/domain';
import { TaskOutcome, RoutineExecution, friendlyTaskError, taskDisplayPrompt, taskOutcome } from './task-outcome';
import { planSourceLabel } from './PlanAppSource';

/** History describes the grant selected for this task, even after the plan changes or the connection is removed. */
export function RunSource({ task, current }: { task: TaskRecord; current?: TaskRecord['appSource'] }) {
  const { appSource, appSourceReceipt } = task;
  if (task.messageRecalledAt || (!appSource && !current)) return null;
  if (!appSource) return <span className="run-source">当时未限定应用资料</span>;
  const previous = current?.connectorId === appSource.connectorId && current.revision !== appSource.revision;
  return (
    <span className="run-source">
      {previous ? '原连接只读' : '当时只读'} · <bdi>{planSourceLabel(appSource, appSourceReceipt)}</bdi>
    </span>
  );
}

export function TaskPanel({
  tasks,
  onCancel,
  onRetry,
  retryingTaskId,
}: {
  tasks: TaskRecord[];
  onCancel: (id: string) => void;
  onRetry?: (id: string) => void;
  retryingTaskId?: string;
}) {
  return (
    <section className="task-panel">
      <h3>
        工作记录 <span>{tasks.length}</span>
      </h3>
      <p className="small muted">任务和结果会持续保存。这里显示聊天中已加载的运行记录。</p>
      {tasks.length === 0 ? (
        <div className="task-empty">
          <span>◇</span>
          <p>
            交代第一件事
            <br />
            这里会记录它的进展。
          </p>
        </div>
      ) : (
        [...tasks].reverse().map(t => (
          <article className="task-entry" key={t.taskId}>
            <div className="task-meta">
              <TaskOutcome task={t} />
              <time>
                {new Date(t.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })}
              </time>
            </div>
            <RoutineExecution task={t} />
            {t.origin === 'delegation' && <div className="delegated-task-label">来自主助手的任务</div>}
            <p>{taskDisplayPrompt(t)}</p>
            <RunSource task={t} />
            <ModelUsageBadge usage={t.modelUsage} />
            <TaskArtifacts task={t} />
            {taskOutcome(t).reply !== 'failed' && <div className="small muted">{t.phase}</div>}
            {friendlyTaskError(t) && <div className="small reply-error">{friendlyTaskError(t)}</div>}
            {taskOutcome(t).canRetry && onRetry && (
              <button className="retry-reply-button" disabled={Boolean(retryingTaskId)} onClick={() => onRetry(t.taskId)}>
                {retryingTaskId === t.taskId ? '正在请求重试…' : '重试聊天回复'}
              </button>
            )}
            <details>
              <summary>执行信息</summary>
              <div>
                职责版本 {t.botSnapshot.profileVersion} · 请求上限 {t.maxRequests}
                <br />
                Pi 会话 {t.conversationId ?? '等待创建'}
                <br />
                任务 {t.taskId}
              </div>
            </details>
            {['queued', 'running'].includes(t.status) && (
              <button className="small text-button" onClick={() => onCancel(t.taskId)}>
                取消此任务
              </button>
            )}
          </article>
        ))
      )}
    </section>
  );
}
