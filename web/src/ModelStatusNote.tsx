import type { LiveOutcome } from '../../src/contracts/domain';
import { availabilityFromMode, type ModelAvailability } from './api';
import { dayLabel } from './chat-timeline';
import { CONNECT_MODEL_LABEL } from './onboarding';

// Older outcomes carry their day, so an old success is not read as a recent one.
function when(iso: string, now: Date): string {
  const time = new Date(iso).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Shanghai',
  });
  const day = dayLabel(iso, now);
  return day === '今天' ? time : `${day} ${time}`;
}

export type ModelStatus = {
  text: string;
  tone: 'unknown' | 'unconfigured' | 'unavailable' | 'simulation' | 'idle' | 'ok' | 'failed';
};

// A saved credential does not mean replies work, so the status reports availability and real outcome.
export function modelStatus(
  mode: string,
  now: Date,
  outcome?: LiveOutcome,
  availability?: ModelAvailability,
): ModelStatus {
  const effective = availabilityFromMode(mode, availability);
  if (!effective) return { text: '', tone: 'unknown' };
  if (effective.mode === 'unconfigured') {
    return { text: '未连接模型服务', tone: 'unconfigured' };
  }
  if (effective.mode === 'unavailable') {
    const reason = effective.reason?.trim();
    return {
      text: reason ? `模型服务暂不可用 · ${reason}` : '模型服务暂不可用',
      tone: 'unavailable',
    };
  }
  if (effective.mode === 'simulation') {
    return { text: '开发模拟模式 · 回复不是真实模型', tone: 'simulation' };
  }
  if (!outcome) return { text: '已连接 · 还没有真实回复', tone: 'idle' };
  if (outcome.state === 'failed') {
    // Only a recorded model reason points at the connection; other failures are explained in the work log.
    if (outcome.reason) return { text: `最近一次回复失败 · ${when(outcome.at, now)}`, tone: 'failed' };
    return { text: `最近一次回复失败（原因见工作记录）· ${when(outcome.at, now)}`, tone: 'idle' };
  }
  if (outcome.state === 'pending') return { text: '已连接 · 正在回复', tone: 'ok' };
  return { text: `已连接 · 最近回复正常 ${when(outcome.at, now)}`, tone: 'ok' };
}

/** Keep a single direct connect label across empty workspace, settings, and helper prompts. */
export function connectLabel(offerFreeModel = false): string {
  return offerFreeModel ? '输入邀请码' : CONNECT_MODEL_LABEL;
}

type SimulationStripProps = {
  mode: string;
  availability?: ModelAvailability;
  offerFreeModel?: boolean;
  /** An active welcome/card connect button already occupies the view. */
  cardOffersConnect?: boolean;
  onConnect: () => void;
};

// Normal unconfigured/unavailable/live clients never render a simulation strip; only explicit dev simulation does.
export function SimulationStrip({
  mode,
  availability,
  offerFreeModel,
  cardOffersConnect,
  onConnect,
}: SimulationStripProps) {
  const effective = availabilityFromMode(mode, availability);
  if (effective?.mode !== 'simulation') return null;
  return (
    <div className="simulation-strip" role="status">
      <span className="mode-dot simulation" aria-hidden="true" />
      <span>开发模拟模式 · 当前为本地测试回复，非真实模型</span>
      {!cardOffersConnect && (
        <button type="button" onClick={onConnect}>{connectLabel(offerFreeModel)}</button>
      )}
    </div>
  );
}

/** A connected credential and an actual reply remain separate facts in the quiet composer footer. */
export function ModelStatusNote({ status }: { status: ModelStatus }) {
  if (['simulation', 'unconfigured', 'unavailable'].includes(status.tone)) return null;
  const suffix = '消息与任务本地保存';
  return (
    <p className={`composer-model-status ${status.tone}`} role="status">
      {status.text || '正在读取模型状态'} · {suffix}
    </p>
  );
}
