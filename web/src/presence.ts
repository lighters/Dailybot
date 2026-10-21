import { useEffect, useState } from 'react';
import type { BotActivity, CurrentTask } from '../../src/contracts/domain';

export type Presence = CurrentTask['status'];

const PROMPT_PREVIEW = 28;
const TICK_MS = 1000;

/** What the avatar ring shows: the Bot's current task runs or waits its turn; nothing while the Bot is idle. */
export function presenceOf(activity?: BotActivity): Presence | undefined {
  return activity?.current?.status;
}

function elapsed(from: string, now: Date): string {
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 1000));
  if (seconds < 60) return `已用 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `已用 ${minutes} 分 ${seconds % 60} 秒` : `已用 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

function preview(prompt: string): string {
  const flat = prompt.replace(/\s+/gu, ' ').trim();
  return flat.length > PROMPT_PREVIEW ? `${flat.slice(0, PROMPT_PREVIEW)}…` : flat;
}

/**
 * The hover sentence (after Grok Bot): who is on which step, then the request, the time spent and what else waits.
 * Queued work says it is waiting instead of counting time it has not used yet.
 */
export function presenceText(
  name: string,
  activity: BotActivity | undefined,
  now: Date
): { headline: string; detail: string } | undefined {
  const current = activity?.current;
  if (!activity || !current) return undefined;
  const others = activity.running - 1;
  const more = others > 0 ? `另有 ${others} 项任务` : '';
  const request = `「${preview(current.prompt)}」`;
  if (current.status === 'queued') {
    return { headline: `${name} 排队中`, detail: `${request}· ${['等前面的任务完成', more].filter(Boolean).join(' · ')}` };
  }
  const rest = [elapsed(current.createdAt, now), more, '关掉页面也会继续'].filter(Boolean).join(' · ');
  return { headline: `${name} 正在${current.step ?? '处理'}`, detail: `${request}· ${rest}` };
}

/** The time, re-read every second while `active` so elapsed times tick; a fixed time (tests) never ticks. */
export function useNow(active: boolean, fixed?: Date): Date {
  const [ticked, setTicked] = useState(() => new Date());
  useEffect(() => {
    if (fixed || !active) return;
    const timer = window.setInterval(() => setTicked(new Date()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [fixed, active]);
  return fixed ?? ticked;
}
