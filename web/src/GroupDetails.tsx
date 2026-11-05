import { PanelIdentityActions } from './SidePanel';
import { useState } from 'react';
import type { BotDefinition, TaskRecord } from '../../src/contracts/domain';
import { GROUP_MEMBER_MAX, GROUP_TRANSCRIPT_MESSAGES, type GroupListing } from '../../src/contracts/group-chat';
import { Avatar } from './ChatMessages';
import { GroupMark } from './GroupMark';
import { Icon } from './icons';
import { shanghaiTime } from './shanghai-time';
import { TaskOutcome, taskDisplayPrompt, type PresentedTask } from './task-outcome';

const RECENT_ROWS = 3;
const WHO_SPEAKS = '你 @ 了谁，谁按点名顺序回复；后面的能看到前面的回复';
const WHO_SPEAKS_NOTE = (host: string) => `没有 @ 时只有 ${host} 回答，它可以提议交给某位成员，由你确认`;
const WHAT_MEMBERS_SEE = `成员能看到：这个群最近 ${GROUP_TRANSCRIPT_MESSAGES} 条消息和本次资料`;
const WHAT_MEMBERS_MISS = '看不到你和它们各自的单独聊天，也看不到别的助手的记忆';

type GroupDetailsProps = {
  view: GroupListing;
  bots: BotDefinition[];
  /** The group's messages as tasks, oldest first. */
  runs: TaskRecord[];
  busy: boolean;
  onChange: (memberBotIds: string[]) => void;
  onArchive: () => void;
  onOpenTask: (taskId: string) => void;
};

/** How many of the message's members replied: the closing is the host's, the rest are members. */
function runSummary(run: TaskRecord): string {
  const members = run.delegations?.length ?? 0;
  return members ? `${members} 位成员` : '主持回答';
}

function RunRow({ run, onOpen }: { run: TaskRecord; onOpen: () => void }) {
  return (
    <button className="panel-row panel-link" onClick={onOpen}>
      <span className="panel-row-main">
        <span className="panel-row-title">{taskDisplayPrompt(run as PresentedTask)}</span>
        <small>{shanghaiTime(run.createdAt)} · <TaskOutcome task={run as PresentedTask}/> · {runSummary(run)}</small>
      </span>
      <span aria-hidden="true">›</span>
    </button>
  );
}

/**
 * 群聊详情 (Design.md 入口清单): one page headed by the group's identity, then members, who speaks when, recent runs and
 * archiving; adding a member and the full work record are sub-views with 返回详情.
 */
export function GroupDetails({ view, bots, runs, busy, onChange, onArchive, onOpenTask }: GroupDetailsProps) {
  const [page, setPage] = useState<'page' | 'add' | 'runs'>('page');
  const [confirming, setConfirming] = useState(false);
  const { group, host, members } = view;
  const active = group.status === 'active';
  const ids = members.map(bot => bot.botId);
  const candidates = bots.filter(bot => !bot.isMain && bot.status === 'active' && !ids.includes(bot.botId));
  const full = members.length >= GROUP_MEMBER_MAX;
  const newest = [...runs].reverse();
  if (page !== 'page') {
    return (
      <>
        <div className="panel-subhead">
          <button className="panel-round" aria-label="返回详情" onClick={() => setPage('page')}><Icon name="back"/></button>
          <strong className="panel-top-title">{page === 'add' ? '添加助手' : '工作记录'}</strong>
        </div>
        <section className="panel-group">
          <div className="panel-card">
            {page === 'add' && (candidates.length === 0
              ? <p className="details-empty">没有可以加入的专业助手。先在左栏“新建”里创建一位。</p>
              : candidates.map(bot => (
                <div className="panel-row" key={bot.botId}>
                  <Avatar bot={bot}/>
                  <span className="panel-row-main">
                    <span className="panel-row-title">{bot.name}</span>
                    <small>{bot.purpose}</small>
                  </span>
                  <button
                    className="panel-row-action"
                    disabled={busy || full}
                    onClick={() => { onChange([...ids, bot.botId]); setPage('page'); }}
                  >
                    添加
                  </button>
                </div>
              )))}
            {page === 'runs' && (newest.length === 0
              ? <p className="details-empty">还没有运行记录。</p>
              : newest.map(run => <RunRow key={run.taskId} run={run} onOpen={() => onOpenTask(run.taskId)}/>))}
          </div>
          {page === 'add' && full && <p className="panel-caption">群里最多 {GROUP_MEMBER_MAX} 位专业助手，先移出一位再添加。</p>}
        </section>
      </>
    );
  }
  return (
    <>
      <section className="panel-profile">
        <GroupMark listing={view} size="big"/>
        <strong className="panel-name">{group.name}</strong>
        <span className="panel-role">群聊 · {host.name} 主持{active ? '' : ' · 已归档'}</span>
        <PanelIdentityActions/>
      </section>
      <section className="panel-group">
        <h3>成员</h3>
        <div className="panel-card">
          <div className="panel-row">
            <Avatar bot={host}/>
            <span className="panel-row-main">
              <span className="panel-row-title">{host.name}</span>
              <small>主持 · 没有 @ 时回答，两位以上回复后收尾</small>
            </span>
          </div>
          {members.map(bot => (
            <div className="panel-row" key={bot.botId}>
              <Avatar bot={bot}/>
              <span className="panel-row-main">
                <span className="panel-row-title">{bot.name}</span>
                <small>{bot.status === 'active' ? bot.purpose : '已归档 · 不能 @，恢复它或移出'}</small>
              </span>
              <button
                className="panel-row-action"
                aria-label={`移出 ${bot.name}`}
                disabled={!active || busy || members.length <= 1}
                onClick={() => onChange(ids.filter(id => id !== bot.botId))}
              >
                移出
              </button>
            </div>
          ))}
          <button className="panel-row panel-link" disabled={!active || busy} onClick={() => setPage('add')}>
            <span className="panel-row-main">
              <span className="panel-row-title">添加助手</span>
              <small>最多 {GROUP_MEMBER_MAX} 位专业助手</small>
            </span>
            <span aria-hidden="true">›</span>
          </button>
        </div>
      </section>
      <section className="panel-group">
        <h3>谁在什么时候说话</h3>
        <div className="panel-card">
          <div className="panel-row">
            <span className="panel-row-main">
              <span className="panel-row-title">{WHO_SPEAKS}</span>
              <small>{WHO_SPEAKS_NOTE(host.name)}</small>
            </span>
          </div>
          <div className="panel-row">
            <span className="panel-row-main">
              <span className="panel-row-title">{WHAT_MEMBERS_SEE}</span>
              <small>{WHAT_MEMBERS_MISS}</small>
            </span>
          </div>
        </div>
      </section>
      <section className="panel-group">
        <div className="panel-group-heading">
          <h3>最近运行</h3>
          <button className="panel-more" onClick={() => setPage('runs')}>全部 {runs.length} ›</button>
        </div>
        <div className="panel-card">
          {newest.length === 0
            ? <p className="details-empty">还没有运行记录。在群里发第一条消息，这里会记录它的进展。</p>
            : newest.slice(0, RECENT_ROWS).map(run => <RunRow key={run.taskId} run={run} onOpen={() => onOpenTask(run.taskId)}/>)}
        </div>
      </section>
      {active && (
        <section className="panel-group">
          <div className="panel-card">
            {confirming ? (
              <div className="panel-row">
                <span className="panel-row-main">
                  <span className="panel-row-title">归档群聊？</span>
                  <small>消息都会保留，之后不能再在这个群里发消息</small>
                </span>
                <button className="panel-row-action" disabled={busy} onClick={() => setConfirming(false)}>取消</button>
                <button className="panel-row-action danger" disabled={busy} onClick={onArchive}>归档</button>
              </div>
            ) : (
              <button className="panel-row panel-link danger" disabled={busy} onClick={() => setConfirming(true)}>
                <span className="panel-row-main"><span className="panel-row-title">归档群聊</span></span>
              </button>
            )}
          </div>
          {busy && <p className="panel-caption">群里还有消息在进行，先停止再改成员或归档。</p>}
        </section>
      )}
    </>
  );
}
