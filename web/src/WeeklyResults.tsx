import { useEffect, useState } from 'react';
import type { WeeklyResults } from '../../src/contracts/result-practice';
import { api } from './api';
import { coalesced, subscribeProductEvents } from './events';

/** Only mounted while the user is looking at this week's counts. */
export function WeeklyReport() {
  const [counts, setCounts] = useState<WeeklyResults>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    let disconnected = false;
    const refresh = coalesced(async () => {
      if (!active) return;
      try {
        const next = await api<WeeklyResults>('/api/deliverables/weekly');
        if (active) { setCounts(next); setFailed(false); }
      } catch {
        if (active) { setCounts(undefined); setFailed(true); }
      }
    });
    refresh();
    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (events.some(e => e.type === 'message.recalled' || e.type === 'bot.updated'
          || (e.type === 'task.updated' && (e.data.deliverableId || e.data.status === 'succeeded')))) refresh();
      },
      onReset: refresh,
      onConnection(connected) {
        if (connected && disconnected) refresh();
        disconnected = !connected;
      },
    });
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [retry]);

  if (failed) return <p className="details-error" role="alert">
    无法读取本周统计。<button type="button" className="results-refresh" onClick={() => { setFailed(false); setRetry(n => n + 1); }}>
      重试
    </button>
  </p>;
  if (!counts) return <p className="results-note" role="status">正在核对采用记录…</p>;
  return <>
    <strong role="status">标记采用 {counts.adopted} 份 · 完成 {counts.completed} 份</strong>
    <p className="results-note">{counts.from} 至 {counts.through}，上海时间。统计所有助手的个人成果，含候选，排除模拟和不完整的回复。</p>
    <p className="results-note">采用按标记时间算，完成按生成时间算。多个版本只计一份。浏览、下载和自动保存不计为采用。</p>
  </>;
}
