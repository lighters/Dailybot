import { createHash } from 'node:crypto';
import { hook, ToolTask, type HookRegistration, type ToolExecutionResult } from '@earendil-works/pi-durable';
import type { ProductStore } from '../storage/product-store.js';
import type { TaskRecord } from '../contracts/domain.js';
import { runIdFor, type RunScopeApi } from './run-scope.js';

/** Identical calls in a row, each with an unchanged result, that count as a loop (R1-08). */
export const LOOP_REPEAT_LIMIT = 3;
/** One record per task and repeated call; read to decide whether stopping loops is worth it. */
export const LOOP_SIGNAL = 'loop-signal';
/**
 * The tool error the model gets instead of the third identical refused call (#72): a refusal does not change with
 * the wording of the next attempt, so the user has to decide.
 */
export const REPEATED_REJECTION = '同样的请求已被拒绝两次，请把情况告诉用户，不要再换写法重试';
const TRACE = 'tool-trace';
const TRACE_LENGTH = 20;
const HASH_LENGTH = 16;

export interface LoopSignal {
  taskId: string;
  tool: string;
  /** How many identical calls in a row, so far. */
  repeats: number;
  /** Shadow: recorded only, the call still ran. Blocked: the call was refused before it ran. */
  mode: 'shadow' | 'blocked';
  firstAt: string;
  lastAt: string;
}

interface TraceEntry {
  /** The model's tool call id: a call Pi replays after a crash is the same call, not a repeat. */
  id: string;
  call: string;
  result: string;
  /** The product refused the call (see isRejection); absent in traces written before #72. */
  rejected?: true;
}

// Models reorder argument keys freely; the same arguments in another order are the same call.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
}

// Runs before Pi bounds the content, so a large result (a fetched page) is hashed in full; that takes milliseconds.
const hash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex').slice(0, HASH_LENGTH);

const callHash = (call: { name: string; arguments: unknown }): string => hash([call.name, call.arguments]);

function firstJson(content: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(content)) return;
  for (const part of content) {
    if (!part || typeof part !== 'object' || !('text' in part) || typeof part.text !== 'string') continue;
    try {
      const parsed: unknown = JSON.parse(part.text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Not every tool answers in JSON; prose is never a refusal.
    }
    return;
  }
}

/**
 * Product tools refuse in three shapes: `{ rejected: true }` (guards, waiting for an answer, an AppError or
 * ConnectorRefusal of the product's own; with or without an error result), a command the product
 * or the user denied (`status: 'denied'`) and a hand-off whose every member was refused (`results[].status ===
 * 'rejected'`). An error result alone is not a refusal (review #79): a page that timed out or a command that failed
 * may succeed when tried again, and the request budget already bounds how often.
 */
function isRejection(content: ToolExecutionResult['content']): boolean {
  const data = firstJson(content);
  if (!data) return false;
  if (data.rejected === true || data.status === 'denied') return true;
  const results = data.results;
  return Array.isArray(results) && results.length > 0
    && results.every(item => item && typeof item === 'object' && 'status' in item && item.status === 'rejected');
}

function record(store: ProductStore, taskId: string, tool: string, call: string, repeats: number, mode: LoopSignal['mode']): void {
  const id = `${taskId}:${call}`;
  const now = new Date().toISOString();
  const known = store.get<LoopSignal>(LOOP_SIGNAL, id);
  store.put(LOOP_SIGNAL, id, {
    taskId,
    tool,
    repeats: Math.max(repeats, known?.repeats ?? 0),
    // Once a call was blocked, the record keeps saying so.
    mode: known?.mode === 'blocked' ? 'blocked' : mode,
    firstAt: known?.firstAt ?? now,
    lastAt: now,
  } satisfies LoopSignal);
}

/**
 * Adds one finished call to the task's trace; a run of identical calls whose result never changed is recorded as a
 * loop signal. Shadow stage for everything but repeated refusals: nothing is blocked or changed here.
 */
export function recordToolCall(
  store: ProductStore,
  taskId: string,
  call: { id: string; name: string; arguments: unknown },
  result: Pick<ToolExecutionResult, 'content'>
): void {
  const entry: TraceEntry = {
    id: call.id,
    call: callHash(call),
    result: hash(result.content),
    ...(isRejection(result.content) ? { rejected: true } : {}),
  };
  const previous = store.get<TraceEntry[]>(TRACE, taskId) ?? [];
  if (previous.at(-1)?.id === call.id) return;
  const trace = [...previous, entry].slice(-TRACE_LENGTH);
  store.put(TRACE, taskId, trace);
  let repeats = 0;
  for (let i = trace.length - 1; i >= 0 && trace[i].call === entry.call && trace[i].result === entry.result; i--) {
    repeats++;
  }
  if (repeats < LOOP_REPEAT_LIMIT) return;
  record(store, taskId, call.name, entry.call, repeats, 'shadow');
}

/**
 * The one enforced case (#72): the same call, refused the last LOOP_REPEAT_LIMIT - 1 times in a row, is not run again.
 * Returns the tool error to give the model, or nothing when the call may run.
 */
function blockedRepeat(store: ProductStore, taskId: string, call: { name: string; arguments: unknown }): string | undefined {
  const trace = store.get<TraceEntry[]>(TRACE, taskId) ?? [];
  const recent = trace.slice(-(LOOP_REPEAT_LIMIT - 1));
  const current = callHash(call);
  if (recent.length < LOOP_REPEAT_LIMIT - 1 || !recent.every(entry => entry.call === current && entry.rejected)) return;
  record(store, taskId, call.name, current, LOOP_REPEAT_LIMIT, 'blocked');
  return REPEATED_REJECTION;
}

/** Pi's hooks around every tool call; returning nothing keeps the call and its result as they are. */
export function loopGuardHook(store: ProductStore, readTools?: ReadonlySet<string>): HookRegistration {
  return hook(ToolTask, {
    async beforeTool(call, api, context) {
      const runId = await runIdFor(api as RunScopeApi, context);
      const task = store.get<TaskRecord>('task', runId);
      if (task?.status === 'cancelled' || task?.cancellationPending) return { block: '任务已停止。' };
      if (task && readTools && !readTools.has(call.name)) {
        if (task.steerFrom) return { block: '修改后的任务只能读取资料。' };
        if (!task.actionStarted) store.put('task', runId, { ...task, actionStarted: true });
      }
      const block = blockedRepeat(store, runId, call);
      return block ? { block } : undefined;
    },
    async afterTool(call, result, api, context) {
      recordToolCall(store, await runIdFor(api as RunScopeApi, context), call, result);
      return undefined;
    },
  });
}
