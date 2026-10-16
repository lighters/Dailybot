import { newRequestId } from './request-id';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActionProposal, BotDefinition, ChatMessage, TaskRecord } from '../../src/contracts/domain';
import type { TaskStep } from '../../src/contracts/events.js';
import { api } from './api';
import { BotCreate } from './BotCreate';
import { BotProfile } from './BotProfile';
import { TaskPanel } from './TaskPanel';
import { ModelPanel } from './ModelPanel';
import { ModelUsageBadge } from './ModelUsage';
import { Onboarding } from './Onboarding';
import { BotDetails } from './BotDetails';
import { MessageContent } from './MessageContent';
import { eventsTouch, subscribeProductEvents } from './events';
import { Icon } from './icons';
import { DelegationCard, DelegationPicker, eligibleDelegationBots } from './Delegation';
import { TaskArtifactLink, TaskLibrarySnapshot } from './TaskArtifacts';
import { TaskSteps } from './TaskSteps';
import { ProposalCard } from './ProposalCard';
import {
  TaskOutcome,
  RoutineExecution,
  scheduledExecutionLabel,
  friendlyTaskError,
  taskOutcome,
  type PresentedTask,
} from './task-outcome';
type Chat = {
  bot: BotDefinition;
  messages: ChatMessage[];
  tasks: TaskRecord[];
  delegatedTasks?: TaskRecord[];
  proposals?: ActionProposal[];
  hasMore?: boolean;
};
function Avatar({ bot, big = false }: { bot: BotDefinition; big?: boolean }) {
  return <span className={`avatar ${big ? 'big' : ''}`} style={{ background: bot.color }}>{<Icon name="spark"/>}</span>;
}

export function App() {
  const [bots, setBots] = useState<BotDefinition[]>([]); const [selected, setSelected] = useState(localStorage.getItem('dailybot.selected') ?? '');
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const [chat, setChat] = useState<Chat>(); const [creating, setCreating] = useState(false); const [editing, setEditing] = useState(false);
  const [showAll, setShowAll] = useState(false); const [showTasks, setShowTasks] = useState(false); const [mobileNav, setMobileNav] = useState(false);
  const [delegationOpen, setDelegationOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(() => window.innerWidth > 960);
  const [onboarding, setOnboarding] = useState(() => !localStorage.getItem('dailybot.onboarding.completed'));
  const [modelPanel, setModelPanel] = useState(false); const [mode, setMode] = useState('simulation');
  const [retryingTaskId, setRetryingTaskId] = useState<string>(); const retryIntents = useRef(new Map<string,string>());
  const [draft, setDraft] = useState(''); const [sending, setSending] = useState(false); const [error, setError] = useState(''); const [calls, setCalls] = useState(0);
  const [taskSteps, setTaskSteps] = useState<Record<string, TaskStep[]>>({});
  const [deltas, setDeltas] = useState<Record<string, string>>({});
  const loadedStepsRef = useRef<Set<string>>(new Set());
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const messageRequest = useRef({ fingerprint: '', id: newRequestId() }); const bottom = useRef<HTMLDivElement>(null);

  const loadTaskSteps = useCallback(async (taskId: string) => {
    try {
      const res = await api<{ steps: TaskStep[] }>(`/api/tasks/${taskId}/steps`);
      setTaskSteps(prev => ({ ...prev, [taskId]: res.steps }));
    } catch {
      // Ignore step loading errors
    }
  }, []);
  const refresh = useCallback(async (initial = false) => {
    try {
      const [{ bots: next }, status] = await Promise.all([api<{ bots: BotDefinition[] }>('/api/bots'), api<{ modelRequests: number; mode: string }>('/api/status')]);
      setBots(next); setCalls(status.modelRequests); setMode(status.mode); setError(previous => previous === 'Failed to fetch' ? '' : previous);
      let id = selectedRef.current;
      if (!next.some(b => b.botId === id)) { id = next.find(b => b.isMain)?.botId ?? next[0]?.botId ?? ''; if (id) setSelected(id); }
      if (id) {
        const value = await api<Chat>(`/api/bots/${id}/chat`);
        const navigation = localStorage.getItem('dailybot.navigation');
        if (navigation) {
          try {
            const intent = JSON.parse(navigation) as { taskId: string; originBotId: string };
            const task = value.tasks.find(t => t.taskId === intent.taskId);
            if (task?.status === 'succeeded' && task.createdBotId && selectedRef.current === intent.originBotId) {
              localStorage.setItem('dailybot.selected', task.createdBotId); localStorage.removeItem('dailybot.navigation');
              selectedRef.current = task.createdBotId; setSelected(task.createdBotId); setMobileNav(false); return;
            }
            if (task && ['succeeded', 'failed', 'cancelled'].includes(task.status)) localStorage.removeItem('dailybot.navigation');
          } catch { localStorage.removeItem('dailybot.navigation'); }
        }
        if (selectedRef.current === id || initial) setChat(value);
      }
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const resetTimer = (connected: boolean) => {
      if (timer) window.clearInterval(timer);
      const intervalMs = connected ? 30000 : 800;
      timer = window.setInterval(() => {
        if (!document.hidden) void refresh();
      }, intervalMs);
    };

    void refresh(true);
    resetTimer(false);

    const unsubscribe = subscribeProductEvents({
      onDelta(delta) {
        if (!active) return;
        setDeltas(prev => ({ ...prev, [delta.taskId]: delta.text }));
      },
      onEvents(events) {
        if (!active) return;
        let shouldRefresh = false;
        for (const e of events) {
          if (e.taskId && (e.type === 'step.updated' || e.type === 'task.updated')) {
            void loadTaskSteps(e.taskId);
          }
          if (e.taskId && e.type === 'task.updated') {
            const data = e.data as { status?: string } | undefined;
            if (data?.status === 'succeeded' || data?.status === 'failed' || data?.status === 'cancelled') {
              setDeltas(prev => {
                if (!prev[e.taskId!]) return prev;
                const next = { ...prev };
                delete next[e.taskId!];
                return next;
              });
            }
          }
          if (
            eventsTouch([e], { botId: selectedRef.current }) ||
            e.type === 'bot.updated' ||
            e.type === 'settings.updated'
          ) {
            shouldRefresh = true;
          }
        }
        if (shouldRefresh) {
          void refresh();
        }
      },
      onReset() {
        if (!active) return;
        setDeltas({});
        void refresh();
      },
      onConnection(connected) {
        if (!active) return;
        resetTimer(connected);
      },
    });

    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
      unsubscribe();
    };
  }, [loadTaskSteps, refresh]);

  useEffect(() => {
    if (!chat?.tasks) return;
    for (const t of chat.tasks.slice(-10)) {
      if (!loadedStepsRef.current.has(t.taskId) || ['queued', 'running'].includes(t.status)) {
        loadedStepsRef.current.add(t.taskId);
        void loadTaskSteps(t.taskId);
      }
    }
  }, [chat?.tasks, loadTaskSteps]);
  useEffect(() => {
    localStorage.setItem('dailybot.selected', selected); setChat(undefined); setDelegationOpen(false); setDraft(localStorage.getItem(`dailybot.draft.${selected}`) ?? '');
    if (selected) { const id = selected; void api<Chat>(`/api/bots/${id}/chat`).then(value => { if (selectedRef.current === id) setChat(value); }).catch(e => setError(e.message)); }
  }, [selected]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [chat?.messages.length]);
  useEffect(() => { const input = composerInput.current; if (input) { input.style.height = '30px'; input.style.height = `${Math.min(120, Math.max(30, input.scrollHeight))}px`; } }, [draft]);
  const current = bots.find(b => b.botId === selected);
  function updateDraft(value: string) { setDraft(value); localStorage.setItem(`dailybot.draft.${selected}`, value); }
  function switchBot(id: string) { setSelected(id); setMobileNav(false); setError(''); }
  async function send(event: React.FormEvent) {
    event.preventDefault(); await sendContent(draft);
  }
  async function sendContent(value: string, stayOnMain = false): Promise<boolean> {
    if (!value.trim() || sending || !current) return false;
    const id = current.botId; const content = value.trim(); const fingerprint = `${id}:${content}`;
    const key = `dailybot.pending.${id}`; const saved = localStorage.getItem(key);
    if (saved) messageRequest.current = JSON.parse(saved);
    if (messageRequest.current.fingerprint !== fingerprint) messageRequest.current = { fingerprint, id: newRequestId() };
    localStorage.setItem(key, JSON.stringify(messageRequest.current)); setSending(true); setError('');
    try {
      const result = await api<TaskRecord>(`/api/bots/${id}/messages`, { content, requestId: messageRequest.current.id });
      if (current.isMain && !stayOnMain) localStorage.setItem('dailybot.navigation', JSON.stringify({ taskId: result.taskId, originBotId: id }));
      localStorage.removeItem(key); localStorage.removeItem(`dailybot.draft.${id}`);
      if (selectedRef.current === id) setDraft(''); messageRequest.current = { fingerprint: '', id: newRequestId() }; await refresh(); return true;
    } catch (e) { setError((e as Error).message); return false; } finally { setSending(false); }
  }
  function openTask(id: string) { const message = document.getElementById(`task-message-${id}-assistant`) ?? document.getElementById(`task-message-${id}-user`); if (message) { if (window.innerWidth <= 800) setDetailsOpen(false); message.scrollIntoView({ behavior: 'smooth', block: 'center' }); message.focus({ preventScroll: true }); } else { setDetailsOpen(false); setShowTasks(true); } }
  async function retryReply(id: string) { if (retryingTaskId) return; const record = chat?.tasks.find(t => t.taskId === id) as PresentedTask | undefined; if (!record || !taskOutcome(record).canRetry) return; const requestId = retryIntents.current.get(id) ?? newRequestId(); retryIntents.current.set(id, requestId); setRetryingTaskId(id); setError(''); try { await api<TaskRecord>(`/api/tasks/${id}/retry-reply`, { requestId }); retryIntents.current.delete(id); await refresh(); } catch (e) { setError((e as Error).message); } finally { setRetryingTaskId(undefined); } }
  async function handleConfirmProposal(proposalId: string) {
    try {
      await api(`/api/proposals/${encodeURIComponent(proposalId)}/confirm`, {
        requestId: newRequestId(),
      });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function handleDismissProposal(proposalId: string) {
    try {
      await api(`/api/proposals/${encodeURIComponent(proposalId)}/dismiss`, {});
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function onUpdated(bot: BotDefinition) { setEditing(false); switchBot(bot.botId); void refresh(); }
  function dismissOnboarding() { localStorage.setItem('dailybot.onboarding.completed', 'true'); setOnboarding(false); }
  useEffect(() => { const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setMobileNav(false); setShowTasks(false); setDetailsOpen(false); setDelegationOpen(false); } }; window.addEventListener('keydown', escape); return () => window.removeEventListener('keydown', escape); }, []);
  const delegationBots = current ? eligibleDelegationBots(current, bots) : [];
  const visible = bots.filter(b => showAll || (!b.hidden && b.status !== 'archived')).sort((a, b) => Number(b.isMain) - Number(a.isMain) || Number(b.pinned) - Number(a.pinned));
  return <div className="app-shell">
    <a className="skip-link" href="#chat-composer">跳到消息输入</a>
    {mobileNav && <button className="nav-scrim" aria-label="关闭 Bot 列表" onClick={() => setMobileNav(false)}/>}
    <nav className={`sidebar ${mobileNav ? 'open' : ''}`} aria-label="Bot 列表">
      <button className="brand" title="Dailybot · 使用指南" aria-label="打开 Dailybot 使用指南" onClick={() => setOnboarding(true)}><Icon name="spark"/></button>
      <div className="bot-list">{visible.map(bot => <button className={`bot-item ${selected === bot.botId ? 'selected' : ''}`} key={bot.botId} onClick={() => switchBot(bot.botId)} title={bot.name} aria-label={`打开 ${bot.name}`} aria-current={selected === bot.botId ? 'page' : undefined}>
        <Avatar bot={bot}/><span className="bot-item-text">{bot.name}</span>{bot.pinned && <span className="pin" aria-label="已置顶"/>}
      </button>)}</div>
      <button className="rail-button new-bot" title="新建 Bot" aria-label="新建 Bot" onClick={() => setCreating(true)}><Icon name="plus"/></button>
      <div className="sidebar-footer">
        <button className="rail-button" title={showAll ? '显示活跃 Bot' : '显示隐藏与归档的 Bot'} aria-label={showAll ? '显示活跃 Bot' : '显示隐藏与归档的 Bot'} aria-pressed={showAll} onClick={() => setShowAll(!showAll)}><Icon name="archive"/></button>
        <button
          className={`rail-button connection-button ${mode === 'live' ? 'is-connected' : ''}`}
          title={`连接模型 · ${calls} 次请求`}
          aria-label="连接模型"
          onClick={() => setModelPanel(true)}
        ><Icon name="settings"/><span className="connection-dot"/></button>
        <button className="account-avatar" title="打开使用指南" aria-label="打开使用指南" onClick={() => setOnboarding(true)}>M</button>
      </div>
    </nav>
    <main className="workspace"><header className="chat-header">
      <button className="mobile-menu icon-button" aria-label="打开 Bot 列表" onClick={() => setMobileNav(!mobileNav)}><Icon name="menu"/></button>
      {current && <button className="bot-heading" onClick={() => { setDetailsOpen(!detailsOpen); setShowTasks(false); }} aria-expanded={detailsOpen}><Avatar bot={current}/><strong>{current.name}</strong><Icon name="chevron"/></button>}
      <div className="header-actions"><button className="icon-button" title="编辑 Bot" aria-label="编辑 Bot" disabled={!current} onClick={() => setEditing(true)}><Icon name="settings"/></button><button className={`icon-button ${showTasks ? 'active' : ''}`} title="工作记录" aria-label="工作记录" onClick={() => { setShowTasks(!showTasks); setDetailsOpen(false); }} aria-pressed={showTasks}><Icon name="history"/></button><button className="icon-button" title="Bot 详情" aria-label="Bot 详情" onClick={() => { setDetailsOpen(!detailsOpen); setShowTasks(false); }} aria-pressed={detailsOpen}><Icon name="panel"/></button></div>
    </header>
    <div className="workspace-content"><section className="conversation" aria-label="独立 Bot 聊天">
      <div className="messages" aria-live="polite">{current && chat?.bot.botId === selected && <>
        {chat.hasMore && <div className="history-notice">仅显示最近 200 条消息</div>}
        {chat.messages.filter(m => m.role === 'user').length === 0 && <div className="welcome"><Avatar bot={current} big/><span className="eyebrow">你的日常，从这里开始</span><h1>一件事，一个好帮手。</h1><p>{current.purpose}</p><div className="starter-actions"><button onClick={() => updateDraft('帮我梳理今天的工作重点')}><Icon name="check"/>梳理工作重点</button><button onClick={() => updateDraft('帮我准备下一场会议')}><Icon name="calendar"/>准备一场会议</button><button onClick={() => setCreating(true)}><Icon name="plus"/>创建专属 Bot</button></div></div>}
        {chat.messages.filter(message => message.role !== 'system').map(message => {
          const record = chat.tasks.find(t => t.taskId === message.taskId) as PresentedTask | undefined;
          const creation = record?.createdBotId;
          const scheduledLabel = record && scheduledExecutionLabel(record);
          const userLabel = record?.origin === 'delegation' ? '来自主助手的任务' : scheduledLabel || '你';
          const author = message.role === 'user' ? userLabel : current.name;
          const messageTime = new Date(message.createdAt).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Asia/Shanghai',
          });
          const isFailedReply = record && taskOutcome(record).reply === 'failed' && /model_error/i.test(message.content);
          const displayContent = isFailedReply ? friendlyTaskError(record) ?? '聊天回复未完成。' : message.content;

          return (
            <article
              className={`message ${message.role} ${
                record?.origin === 'routine'
                  ? 'scheduled-message'
                  : record?.origin === 'delegation'
                    ? 'delegated-message'
                    : ''
              }`}
              id={record ? `task-message-${record.taskId}-${message.role}` : undefined}
              tabIndex={-1}
              key={message.id}
            >
              <div className="message-label">
                {author}
                <time dateTime={message.createdAt}>{messageTime}</time>
              </div>
              {message.role === 'user' && record && scheduledLabel && (
                <div className="scheduled-chat-context">
                  <RoutineExecution task={record} showLabel={false} />
                  <TaskOutcome task={record} />
                </div>
              )}
              {message.role === 'assistant' && record && (
                <>
                  <TaskSteps steps={taskSteps[record.taskId]} />
                  {chat.proposals
                    ?.filter(p => p.taskId === record.taskId)
                    .map(p => (
                      <ProposalCard
                        key={p.proposalId}
                        proposal={p}
                        onConfirm={handleConfirmProposal}
                        onDismiss={handleDismissProposal}
                        onOpenBot={switchBot}
                      />
                    ))}
                </>
              )}
              <div className="message-body">
                <MessageContent content={displayContent} />
              </div>
              {message.role === 'user' && record && (
                <>
                  <TaskLibrarySnapshot task={record} />
                  <DelegationCard
                    task={record}
                    child={chat.delegatedTasks?.find(child => child.taskId === record.delegationResult?.childTaskId)}
                    onOpenBot={switchBot}
                  />
                </>
              )}
              {message.role === 'assistant' && record && <ModelUsageBadge usage={record.modelUsage} />}
              {message.role === 'assistant' && record && <TaskArtifactLink task={record} />}
              {message.role === 'assistant' && creation && (
                <button className="created-bot-link" onClick={() => switchBot(creation)}>
                  打开 {bots.find(b => b.botId === creation)?.name ?? '新 Bot'} 的聊天 <Icon name="arrow" />
                </button>
              )}
              {message.role === 'assistant' && record?.routineResult && !record.replyRetryOf && (
                <div className="routine-receipt-group">
                  <button
                    className="routine-receipt"
                    onClick={() => {
                      setDetailsOpen(true);
                      setShowTasks(false);
                    }}
                  >
                    <Icon name="calendar" />
                    <span>
                      <strong>{record.routineResult.summary}</strong>
                      <TaskOutcome task={record} />
                      <small>查看例行任务</small>
                    </span>
                    <Icon name="chevron" />
                  </button>
                  {taskOutcome(record).canRetry && (
                    <button
                      className="retry-reply-button"
                      disabled={Boolean(retryingTaskId)}
                      onClick={() => void retryReply(record.taskId)}
                    >
                      重试聊天回复
                    </button>
                  )}
                </div>
              )}
            </article>
          );
        })}
        {(chat.tasks as PresentedTask[])
          .filter(t => t.routineResult && !t.replyRetryOf && !chat.messages.some(m => m.taskId === t.taskId && m.role === 'assistant'))
          .map(t => (
            <div key={t.taskId} className="routine-receipt-group">
              <button
                className="routine-receipt"
                onClick={() => {
                  setDetailsOpen(true);
                  setShowTasks(false);
                }}
              >
                <Icon name="calendar" />
                <span>
                  <strong>{t.routineResult!.summary}</strong>
                  <TaskOutcome task={t} />
                  <small>查看例行任务</small>
                </span>
              </button>
              {friendlyTaskError(t) && <p className="receipt-reply-error">{friendlyTaskError(t)}</p>}
              {taskOutcome(t).canRetry && (
                <button
                  className="retry-reply-button"
                  disabled={Boolean(retryingTaskId)}
                  onClick={() => void retryReply(t.taskId)}
                >
                  {retryingTaskId === t.taskId ? '正在请求重试…' : '重试聊天回复'}
                </button>
              )}
            </div>
          ))}
        {chat.tasks
          .filter(t => ['queued', 'running'].includes(t.status))
          .map(t => {
            const partialText = deltas[t.taskId];
            return (
              <div key={t.taskId} className="running-task-card">
                <ModelUsageBadge usage={t.modelUsage} />
                <TaskSteps steps={taskSteps[t.taskId]} />
                {partialText && (
                  <article className="message assistant streaming-message">
                    <div className="message-label">
                      {current.name}
                      <span className="streaming-indicator">回复中…</span>
                    </div>
                    <div className="message-body">
                      <MessageContent content={partialText} />
                    </div>
                  </article>
                )}
                <div className="working">
                  <span className="working-dots"><i /><i /><i /></span>
                  {current.name} 正在处理 <span>任务会持续保存</span>
                </div>
              </div>
            );
          })}
      </>}{!chat && <p className="muted loading">正在加载聊天…</p>}<div ref={bottom}/></div>
      <div className="composer-area">{current?.isMain && current.status === 'active' && <div className="composer-tools"><button className={delegationOpen ? 'selected' : ''} aria-expanded={delegationOpen} disabled={sending} onClick={() => setDelegationOpen(!delegationOpen)}><Icon name="bot"/>交给 Bot</button></div>}{delegationOpen && current?.isMain && current.status === 'active' && <DelegationPicker bots={delegationBots} draft={draft} busy={sending} onSend={content => sendContent(content, true)} onClose={() => setDelegationOpen(false)}/>} {error && <div className="error-banner" role="alert">{error}<button onClick={() => { setError(''); void refresh(); }}>重新连接</button></div>}
        {current?.status !== 'active' && current ? <div className="archived-notice">此 Bot 已归档，聊天记录仍保留。<button onClick={() => setEditing(true)}>恢复 Bot</button></div> : <form className="composer" onSubmit={send}>
          <textarea ref={composerInput} id="chat-composer" aria-label="交代任务" placeholder={current ? `给 ${current.name} 交代一件事…` : '交代一件事…'} value={draft} maxLength={8000} onChange={e => updateDraft(e.target.value)} disabled={sending} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(e); } }}/>
          <div className="composer-bottom"><span>Enter 发送 · Shift + Enter 换行</span><button type="submit" aria-label="发送消息" disabled={sending || !draft.trim() || !current}>{sending ? <span className="send-loading">…</span> : <Icon name="arrow"/>}</button></div>
        </form>}<p className="composer-note">
          <span className={`mode-dot ${mode === 'live' ? 'connected' : ''}`}/>
          {mode === 'live' ? '已连接模型' : '模拟模式'} <span>·</span> 消息与任务本地保存 <button onClick={() => setModelPanel(true)}>模型设置</button>
        </p>
      </div>
    </section>{showTasks && <div className="task-drawer"><button className="drawer-close icon-button" aria-label="关闭工作记录" onClick={() => setShowTasks(false)}><Icon name="close"/></button><TaskPanel tasks={chat?.tasks ?? []} onRetry={id => void retryReply(id)} retryingTaskId={retryingTaskId} onCancel={id => { void api(`/api/tasks/${id}/cancel`, {}).then(() => refresh()).catch(e => setError(e.message)); }}/></div>}{detailsOpen && current && <BotDetails key={current.botId} bot={current} tasks={chat?.tasks ?? []} onClose={() => setDetailsOpen(false)} onUpdated={onUpdated} onRetry={id => void retryReply(id)} retryingTaskId={retryingTaskId} onOpenTask={openTask}/>}</div>
    </main>
    {creating && <BotCreate onClose={() => setCreating(false)} onCreated={bot => { setCreating(false); switchBot(bot.botId); void refresh(); }}/>}
    {editing && current && <BotProfile key={`${current.botId}:${current.profileVersion}`} bot={current} onClose={() => setEditing(false)} onUpdated={onUpdated}/>}
    {modelPanel && <ModelPanel onClose={() => setModelPanel(false)} onChanged={() => void refresh()}/>}
    {onboarding && <Onboarding onCreate={() => { dismissOnboarding(); setCreating(true); }} onConnect={() => { dismissOnboarding(); setModelPanel(true); }} onDismiss={dismissOnboarding}/>}
  </div>;
}
