import type { LiveOutcome } from '../../src/contracts/domain';
import { dayLabel } from './chat-timeline';

// Older outcomes carry their day, so an old success is not read as a recent one.
function when(iso: string, now: Date): string {
  const time = new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' });
  const day = dayLabel(iso, now);
  return day === '今天' ? time : `${day} ${time}`;
}

export type ModelStatus = { text: string; tone: 'unknown' | 'simulation' | 'idle' | 'ok' | 'failed' };

// A saved credential does not mean replies work, so the status reports the last real outcome instead.
export function modelStatus(mode: string, now: Date, outcome?: LiveOutcome): ModelStatus {
  if (!mode) return { text: '', tone: 'unknown' };
  if (mode !== 'live') return { text: '模拟模式', tone: 'simulation' };
  if (!outcome) return { text: '已连接 · 还没有真实回复', tone: 'idle' };
  if (outcome.state === 'failed') {
    // Only a recorded model reason points at the connection; other failures are explained in the work log.
    if (outcome.reason) return { text: `最近一次回复失败 · ${when(outcome.at, now)}`, tone: 'failed' };
    return { text: `最近一次回复失败（原因见工作记录）· ${when(outcome.at, now)}`, tone: 'idle' };
  }
  if (outcome.state === 'pending') return { text: '已连接 · 正在回复', tone: 'ok' };
  return { text: `已连接 · 最近回复正常 ${when(outcome.at, now)}`, tone: 'ok' };
}

/** While the free model is open and not yet connected, the first step is its invite code rather than a provider. */
export function connectLabel(offerFreeModel = false): string {
  return offerFreeModel ? '输入邀请码' : '连接模型';
}

type SimulationStripProps = {
  mode: string;
  offerFreeModel?: boolean;
  /** The welcome card above already offers the same button; one way there is enough. */
  cardOffersConnect?: boolean;
  onConnect: () => void;
};

// An empty mode means /api/status has not answered yet; only a reported simulation shows the strip.
export function SimulationStrip({ mode, offerFreeModel, cardOffersConnect, onConnect }: SimulationStripProps) {
  if (mode !== 'simulation') return null;
  return (
    <div className="simulation-strip" role="status">
      <span className="mode-dot simulation" aria-hidden="true"/>
      <span>模拟模式 · 回复不是真实模型</span>
      {!cardOffersConnect && <button type="button" onClick={onConnect}>{connectLabel(offerFreeModel)}</button>}
    </div>
  );
}

/** A connected credential and an actual reply remain separate facts in the quiet composer footer. */
export function ModelStatusNote({ status }: { status: ModelStatus }) {
  if (status.tone === 'simulation') return null;
  return <p className={`composer-model-status ${status.tone}`} role="status">
    {status.text || '正在读取模型状态'} · 消息与任务本地保存
  </p>;
}
