import type { LiveOutcome } from '../../src/contracts/domain';
import { dayLabel } from './chat-timeline';

type ModelStatusNoteProps = { mode: string; outcome?: LiveOutcome; onOpenModels: () => void; now?: Date };

// Older outcomes carry their day, so an old success is not read as a recent one.
function when(iso: string, now: Date): string {
  const time = new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' });
  const day = dayLabel(iso, now);
  return day === '今天' ? time : `${day} ${time}`;
}

// A saved credential does not mean replies work, so the note reports the last real outcome instead.
type Description = { text: string; tone: 'idle' | 'ok' | 'failed'; modelReason?: boolean };
function describe(mode: string, now: Date, outcome?: LiveOutcome): Description {
  if (mode !== 'live') return { text: '模拟模式', tone: 'idle' };
  if (!outcome) return { text: '已连接模型 · 还没有真实回复', tone: 'idle' };
  if (outcome.state === 'failed') {
    // Only a recorded model reason points at the connection; other failures are explained in the work log.
    const hint = outcome.reason ? '' : '（原因见工作记录）';
    return { text: `最近一次回复失败${hint} · ${when(outcome.at, now)}`, tone: 'failed', modelReason: Boolean(outcome.reason) };
  }
  if (outcome.state === 'pending') return { text: '已连接模型 · 正在回复', tone: 'ok' };
  return { text: `已连接模型 · 最近回复正常 ${when(outcome.at, now)}`, tone: 'ok' };
}

export function ModelStatusNote({ mode, outcome, onOpenModels, now = new Date() }: ModelStatusNoteProps) {
  const { text, tone, modelReason } = describe(mode, now, outcome);
  return (
    <p className={`composer-note model-status-${tone}`}>
      <span className={`mode-dot ${tone === 'ok' ? 'connected' : tone === 'failed' ? 'failed' : ''}`}/>
      {text} <span>·</span> 消息与任务本地保存{' '}
      <button onClick={onOpenModels}>{modelReason ? '检查模型连接' : '模型设置'}</button>
    </p>
  );
}

const CONNECT_PROMPT = '还没有连接模型，现在的回复来自模拟模式，不是真实模型。';

type ModelConnectBannerProps = { mode: string; onConnect: () => void; onDismiss: () => void };

// An empty mode means /api/status has not answered yet; only a reported simulation shows the prompt.
export function ModelConnectBanner({ mode, onConnect, onDismiss }: ModelConnectBannerProps) {
  if (mode !== 'simulation') return null;
  return (
    <div className="connect-banner" role="status">
      <span className="mode-dot"/>
      <p>{CONNECT_PROMPT}</p>
      <button className="connect-banner-action" onClick={onConnect}>连接模型</button>
      <button className="connect-banner-dismiss" aria-label="暂时隐藏连接提示" onClick={onDismiss}>×</button>
    </div>
  );
}
