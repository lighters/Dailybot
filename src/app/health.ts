import type { BuildInfo } from './build-info.js';

export const SCHEDULER_STALL_MS = 30_000;
const ROUTINE_STALL_REASON = 'Routine 调度器超过 30 秒未执行';
const DISPATCHER_STALL_REASON = '任务分发器超过 30 秒未执行';

export interface HealthReport {
  ok: boolean;
  reasons: string[];
  version: BuildInfo | null;
  schemaVersion: number;
  uptimeSec: number;
  scheduler: { routineTickAt: string | null; dispatcherTickAt: string | null };
}

export interface HealthInput {
  now: Date;
  startedAt: Date;
  schemaVersion: number;
  version: BuildInfo | null;
  routineTickAt: Date | null;
  dispatcherTickAt: Date | null;
}

// A scheduler that has not ticked yet is measured from process start, so a fresh host is not reported as stalled.
const stalled = (now: Date, startedAt: Date, tickAt: Date | null): boolean =>
  now.getTime() - (tickAt ?? startedAt).getTime() > SCHEDULER_STALL_MS;

export function computeHealth(input: HealthInput): HealthReport {
  const reasons: string[] = [];
  if (stalled(input.now, input.startedAt, input.routineTickAt)) reasons.push(ROUTINE_STALL_REASON);
  if (stalled(input.now, input.startedAt, input.dispatcherTickAt)) reasons.push(DISPATCHER_STALL_REASON);
  return {
    ok: reasons.length === 0,
    reasons,
    version: input.version,
    schemaVersion: input.schemaVersion,
    uptimeSec: Math.max(0, Math.floor((input.now.getTime() - input.startedAt.getTime()) / 1000)),
    scheduler: {
      routineTickAt: input.routineTickAt?.toISOString() ?? null,
      dispatcherTickAt: input.dispatcherTickAt?.toISOString() ?? null,
    },
  };
}
