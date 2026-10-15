import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { eventsTouch, subscribeProductEvents } from './events';
type Connection = {
  mode: 'simulation' | 'chatgpt';
  modelId: string;
  connected: boolean;
  liveLimit: number;
  liveUsed: number;
  lifetimeLiveUsed?: number;
  maxConcurrentRequests?: number;
  autoSummary?: boolean;
  budget: {
    dailyLiveRequests: number;
    perTaskRequests: number;
  };
  catalog: { id: string; name: string }[];
  login: { status: string; url?: string; message?: string };
};
export function ModelPanel({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [state, setState] = useState<Connection>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [modelId, setModelId] = useState('gpt-6.1-sol');
  const [callbackUrl, setCallbackUrl] = useState('');
  const [dailyLimit, setDailyLimit] = useState(100);
  const [taskLimit, setTaskLimit] = useState(12);
  const [maxConcurrent, setMaxConcurrent] = useState(2);
  const [autoSummary, setAutoSummary] = useState(false);
  const budgetDirty = useRef(false);
  const modelDirty = useRef(false);
  const contextDirty = useRef(false);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const poll = () =>
      api<Connection>('/api/models')
        .then(s => {
          if (!active) return;
          setState(s);
          if (!budgetDirty.current) {
            setDailyLimit(s.budget.dailyLiveRequests);
            setTaskLimit(s.budget.perTaskRequests);
            setMaxConcurrent(s.maxConcurrentRequests ?? 2);
          }
          if (!contextDirty.current) {
            setAutoSummary(Boolean(s.autoSummary));
          }
          if (!modelDirty.current) {
            setModelId(s.modelId || 'gpt-6.1-sol');
          }
        })
        .catch(e => {
          if (active) setError(e.message);
        });

    const resetTimer = (connected: boolean) => {
      if (timer) window.clearInterval(timer);
      const intervalMs = connected ? 30000 : 1000;
      timer = window.setInterval(() => {
        if (!document.hidden) void poll();
      }, intervalMs);
    };

    void poll();
    resetTimer(false);

    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (!active) return;
        if (eventsTouch(events, { types: ['settings.updated'] })) {
          void poll();
        }
      },
      onReset() {
        if (!active) return;
        void poll();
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
  }, []);
  async function action(url: string, body: unknown = {}) {
    setBusy(true); setError('');
    try { await api(url, body); setState(await api<Connection>('/api/models')); onChanged(); return true; }
    catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  }
  return <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="model-title">
    <button className="close" aria-label="关闭模型设置" onClick={onClose}>×</button><h2 id="model-title">连接你的模型</h2>
    <p className="muted">使用 ChatGPT 订阅为 Dailybot 提供真实回复。浏览器授权由 Pi 处理。</p>
    <div className="connection-summary"><strong>{state?.mode === 'chatgpt' ? `当前模型 · ${state.modelId}` : '当前使用模拟 Provider'}</strong><p>今日真实请求：{state?.liveUsed ?? 0} / {state?.liveLimit ?? 100} 次</p><p className="small muted">累计真实请求 {state?.lifetimeLiveUsed ?? 0} 次</p></div>
    <form
      className="model-budget-form"
      onSubmit={e => {
        e.preventDefault();
        void action('/api/models/budget', {
          dailyLiveRequests: dailyLimit,
          perTaskRequests: taskLimit,
          maxConcurrentRequests: maxConcurrent,
        }).then(saved => {
          if (saved) budgetDirty.current = false;
        });
      }}
    >
      <h3>请求预算</h3>
      <div className="model-budget-fields">
        <label>
          每日真实请求上限
          <input
            type="number"
            min={0}
            max={100000}
            step={1}
            required
            value={dailyLimit}
            onChange={e => {
              budgetDirty.current = true;
              setDailyLimit(Number(e.target.value));
            }}
          />
        </label>
        <label>
          每个任务请求上限
          <input
            type="number"
            min={1}
            max={1000}
            step={1}
            required
            value={taskLimit}
            onChange={e => {
              budgetDirty.current = true;
              setTaskLimit(Number(e.target.value));
            }}
          />
        </label>
        <label>
          最大并发请求数
          <input
            type="number"
            min={1}
            max={8}
            step={1}
            required
            value={maxConcurrent}
            onChange={e => {
              budgetDirty.current = true;
              setMaxConcurrent(Number(e.target.value));
            }}
          />
        </label>
      </div>
      <p className="small muted">
        每天按上海时间 00:00 重置今日计数，累计计数保留。失败的真实请求也计入预算。每日上限设为 0
        会停止真实请求；预算持久保存，新任务使用当前的每任务上限；并发控制同时发起的模型请求数（1–8，默认 2），聊天优先出队。
      </p>
      <button className="primary wide" disabled={busy || !state}>
        保存预算
      </button>
    </form>
    <div className="model-context-section">
      <h3>上下文管理</h3>
      <label className="model-context-toggle">
        <input
          type="checkbox"
          checked={autoSummary}
          disabled={busy || !state}
          onChange={e => {
            contextDirty.current = true;
            const next = e.target.checked;
            setAutoSummary(next);
            void action('/api/models/context', { autoSummary: next }).then(saved => {
              if (saved) contextDirty.current = false;
            });
          }}
        />
        Bot 滚动摘要
      </label>
      <p className="small muted">
        开启后，当历史消息超过 40 条时自动生成摘要并缩短历史记录，会消耗模型请求预算。
      </p>
    </div>
    {!state?.connected && state?.login.status !== 'pending' && <button className="primary wide" disabled={busy} onClick={() => void action('/api/models/login')}>使用 ChatGPT 登录</button>}
    {state?.login.status === 'pending' && <><p>{state.login.message}</p>{state.login.url && <a className="auth-link" href={state.login.url} target="_blank" rel="noreferrer">打开 ChatGPT 授权页面</a>}
      <details className="manual-auth"><summary>授权后没有自动返回？</summary><label>粘贴浏览器最后的回调地址<input type="password" autoComplete="off" value={callbackUrl} onChange={e => setCallbackUrl(e.target.value)}/></label><button disabled={!callbackUrl || busy} onClick={() => void action('/api/models/login/callback', { callbackUrl }).then(() => setCallbackUrl(''))}>完成回调</button></details>
      <button className="text-button small" onClick={() => void action('/api/models/login/cancel')}>取消这次登录</button>
    </>}
    {state?.login.status === 'failed' && <p className="error">{state.login.message}</p>}
    {state?.connected && <><p className="connected">ChatGPT 已授权</p><label>用于新任务的模型<select value={modelId} onChange={e => { modelDirty.current = true; setModelId(e.target.value); }}>{state.catalog.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
      <p className="small muted">目录不保证账号可用性，实际请求将验证访问权限。切换不会改变已经开始的任务。</p>
      <button className="primary wide" disabled={busy} onClick={() => void action('/api/models/activate', { modelId })}>启用所选模型</button>
    </>}
    <button className="wide text-button" disabled={busy} onClick={() => void action('/api/models/simulation')}>切回模拟 Provider</button>
    {error && <p className="error" role="alert">{error}</p>}
  </section></div>;
}
