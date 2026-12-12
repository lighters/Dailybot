import { RESPONSIBILITY_GOALS_MAX, type BotResponsibility } from '../../src/contracts/bot-responsibility';
import type { BotRoutine } from '../../src/bots/workspace';
import { TaskOutcome } from './task-outcome';
import { shanghaiTime } from './shanghai-time';

type SummaryRoutine = Pick<BotRoutine, 'name' | 'paused' | 'nextRunAt' | 'trigger' | 'lastError' | 'issueWatch'>;
type Props = {
  summary?: BotResponsibility;
  routines: SummaryRoutine[];
  connected?: boolean;
  active: boolean;
  unavailable: boolean;
};
const HOST_BOUNDARY = '计划在这台电脑上的 Dailybot 运行；电脑睡眠或宿主未运行时不执行。';
const HANDLING_HINT = '在左栏“待处理”查看卡片，在“成果”查看计划结果；决定仍在原聊天里处理。';

export function ResponsibilitySummary({ summary, routines, connected, active, unavailable }: Props) {
  const ready = summary && connected && !unavailable;
  const next = routines.filter(plan => !plan.paused && !plan.trigger && plan.nextRunAt)
    .sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!))[0];
  const mailCount = routines.filter(plan => !plan.paused && plan.trigger).length;
  const pausedCount = routines.filter(plan => plan.paused).length;
  const task = summary?.latestTask;
  const saved = summary?.latestSaved;
  return (
    <section className="panel-group responsibility-summary" aria-label="责任摘要">
      <h3>责任摘要</h3>
      {!ready ? (
        <p className="details-caption" role="status">
          {unavailable ? '暂时无法读取宿主状态，请检查连接后重新加载。'
            : connected === false ? '运行环境未连接，无法确认工作进展。' : '正在读取责任摘要…'}
        </p>
      ) : (
        <div className="panel-card">
          <div className="panel-row">
            <div className="panel-row-main">
              <span className="panel-row-title">当前负责</span>
              {summary.goals.map(goal => (
                <small key={goal.goalId}>{goal.title} · {goal.status === 'paused' ? '已暂停' : '进行中'}</small>
              ))}
              {summary.goalsOmitted > 0 && <small>另有 {summary.goalsOmitted} 个持续目标，完整清单在左栏“目标”。</small>}
              {routines.slice(0, RESPONSIBILITY_GOALS_MAX).map((plan, index) => (
                <small key={index}>{plan.name} · {plan.paused ? '已暂停' : plan.trigger ? '等待新邮件' : '已启用'}</small>
              ))}
              {routines.length > 0 && (
                <small>{routines.length} 个计划{pausedCount > 0 ? ` · ${pausedCount} 个已暂停` : ''}，内容见下方“计划”。</small>
              )}
              {!summary.goals.length && !routines.length && <small>还没有持续目标或计划。</small>}
            </div>
          </div>
          <div className="panel-row">
            <div className="panel-row-main">
              <span className="panel-row-title">{next?.issueWatch ? '下次核对' : '下次运行'}</span>
              {!active ? <small>助手已归档，不会开始新的运行。</small> : (
                <>
                  {next ? (
                    <small>
                      {next.name} · {shanghaiTime(next.nextRunAt!)} · 上海时间（计划时间）
                      {Date.parse(next.nextRunAt!) <= Date.now() && (next.issueWatch ? ' · 已到时间，等待核对' : ' · 已到时间，等待运行')}
                      {next.issueWatch && <>。仅在 {'#'}{next.issueWatch.number} 状态改变时运行。</>}
                    </small>
                  ) : <small>尚未安排下次运行。</small>}
                  {next?.lastError && <small className="panel-row-warning">{next.lastError}</small>}
                  {mailCount > 0 && <small>{mailCount} 个计划等待新邮件，不按固定时间运行。</small>}
                </>
              )}
            </div>
          </div>
          <div className="panel-row">
            <div className="panel-row-main">
              <span className="panel-row-title">最近进展</span>
              {task ? (
                <>
                  <small>{task.replyRetryOf ? '补充已保存计划的确认回复' : task.prompt}</small>
                  <small>
                    {shanghaiTime(task.createdAt)} · <TaskOutcome task={task} />
                    {task.waiting && ' · 需要你处理'}
                    {task.simulation && ' · 模拟结果，不代表真实业务完成'}
                  </small>
                </>
              ) : <small>还没有运行记录。</small>}
              {saved && (
                <small>
                  最近保存：{saved.title} · 第 {saved.version} 版 · {shanghaiTime(saved.createdAt)}
                  {saved.simulation && ' · 模拟结果'}
                </small>
              )}
              {!saved && <small>还没有已保存的成果。</small>}
            </div>
          </div>
          <div className="panel-row">
            <div className="panel-row-main">
              <span className="panel-row-title">需要你处理</span>
              <small>{summary.pendingCount ? `${summary.pendingCount} 件待处理（含群聊中的卡片）。` : '现在没有等你处理的卡片。'}</small>
              {summary.nextPending && (
                <small>
                  {summary.nextPending.group && '群聊 · '}{summary.nextPending.label}：{summary.nextPending.summary}
                </small>
              )}
              <small>{summary.unseenCount ? `${summary.unseenCount} 条未查看的计划结果。` : '没有未查看的计划结果。'}</small>
              {(summary.pendingCount > 0 || summary.unseenCount > 0) && <small>{HANDLING_HINT}</small>}
            </div>
          </div>
        </div>
      )}
      <p className="details-caption">{HOST_BOUNDARY}</p>
    </section>
  );
}
