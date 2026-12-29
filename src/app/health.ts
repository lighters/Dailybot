import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEV_VERSION, type BuildInfo } from './build-info.js';

const INSTANCE_LENGTH = 16;

/**
 * Names the install a host serves without showing its path: ports are machine-wide, so the host answering on an
 * install's port can be another macOS user's. Derived from the data directory, so it needs no stored state.
 */
export function instanceId(dataDir: string): string {
  const path = existsSync(dataDir) ? realpathSync(dataDir) : resolve(dataDir);
  return createHash('sha256').update(path).digest('hex').slice(0, INSTANCE_LENGTH);
}

export const SCHEDULER_STALL_MS = 30_000;
const ROUTINE_STALL_REASON = 'Routine 调度器超过 30 秒未执行';
const DISPATCHER_STALL_REASON = '任务分发器超过 30 秒未执行';

export interface HealthReport {
  ok: boolean;
  reasons: string[];
  version: BuildInfo | null;
  schemaVersion: number;
  activeTasks: number;
  uptimeSec: number;
  scheduler: {
    routineTickAt: string | null;
    dispatcherTickAt: string | null;
    /** Older hosts report only the last tick; a scheduled sleep is distinct from missing a wake. */
    routineWakeAt?: string | null;
    dispatcherWakeAt?: string | null;
  };
  /** Absent from hosts that predate it. */
  instance?: string;
}

export interface HealthInput {
  now: Date;
  startedAt: Date;
  schemaVersion: number;
  activeTasks: number;
  version: BuildInfo | null;
  routineTickAt: Date | null;
  dispatcherTickAt: Date | null;
  routineWakeAt?: Date | null;
  dispatcherWakeAt?: Date | null;
  recoveryPersistenceFailed?: boolean;
  instance: string;
}

// A sleeping scheduler owes its next tick at the armed deadline. With no timer, count from its last tick or startup.
const stalled = (now: Date, startedAt: Date, tickAt: Date | null, wakeAt?: Date | null): boolean =>
  now.getTime() - (wakeAt ?? tickAt ?? startedAt).getTime() > SCHEDULER_STALL_MS;

export function computeHealth(input: HealthInput): HealthReport {
  const reasons: string[] = [];
  if (input.recoveryPersistenceFailed) reasons.push('任务恢复状态无法保存，请检查存储后重启 Dailybot');
  if (stalled(input.now, input.startedAt, input.routineTickAt, input.routineWakeAt)) reasons.push(ROUTINE_STALL_REASON);
  if (stalled(input.now, input.startedAt, input.dispatcherTickAt, input.dispatcherWakeAt)) reasons.push(DISPATCHER_STALL_REASON);
  return {
    ok: reasons.length === 0,
    reasons,
    version: input.version,
    schemaVersion: input.schemaVersion,
    activeTasks: input.activeTasks,
    uptimeSec: Math.max(0, Math.floor((input.now.getTime() - input.startedAt.getTime()) / 1000)),
    scheduler: {
      routineTickAt: input.routineTickAt?.toISOString() ?? null,
      dispatcherTickAt: input.dispatcherTickAt?.toISOString() ?? null,
      routineWakeAt: input.routineWakeAt?.toISOString() ?? null,
      dispatcherWakeAt: input.dispatcherWakeAt?.toISOString() ?? null,
    },
    instance: input.instance,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// A host started before releases carried a version reports none; treat it as a dev build.
function parseBuildInfo(value: unknown): BuildInfo | null {
  if (!isRecord(value)) return null;
  const { version, commit, builtAt, dirty } = value;
  if (typeof commit !== 'string' || typeof builtAt !== 'string' || typeof dirty !== 'boolean') return null;
  return { version: typeof version === 'string' ? version : DEV_VERSION, commit, builtAt, dirty };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

// Narrows an untrusted /api/health body, since the port may be answered by another program.
export function parseHealthReport(value: unknown): HealthReport | null {
  if (!isRecord(value) || !isRecord(value.scheduler)) return null;
  const { ok, reasons, version, schemaVersion, activeTasks, uptimeSec, scheduler } = value;
  const { routineTickAt, dispatcherTickAt, routineWakeAt, dispatcherWakeAt } = scheduler;
  if (typeof ok !== 'boolean' || typeof schemaVersion !== 'number' || typeof uptimeSec !== 'number') return null;
  if (!isStringArray(reasons)) return null;
  const buildInfo = version === null ? null : parseBuildInfo(version);
  if (version !== null && buildInfo === null) return null;
  if (routineTickAt !== null && typeof routineTickAt !== 'string') return null;
  if (dispatcherTickAt !== null && typeof dispatcherTickAt !== 'string') return null;
  return {
    ok,
    reasons,
    version: buildInfo,
    schemaVersion,
    activeTasks: typeof activeTasks === 'number' ? activeTasks : 0,
    uptimeSec,
    scheduler: {
      routineTickAt, dispatcherTickAt,
      ...(typeof routineWakeAt === 'string' || routineWakeAt === null ? { routineWakeAt } : {}),
      ...(typeof dispatcherWakeAt === 'string' || dispatcherWakeAt === null ? { dispatcherWakeAt } : {}),
    },
    ...(typeof value.instance === 'string' ? { instance: value.instance } : {}),
  };
}
