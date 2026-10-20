import { createHash } from 'node:crypto';
import { hook, ToolTask, type HookRegistration } from '@earendil-works/pi-durable';
import type { ProductStore } from '../storage/product-store.js';
import { runIdFor, type RunScopeApi } from './run-scope.js';

/** Identical calls in a row, each with an unchanged result, that count as a loop (R1-08). */
export const LOOP_REPEAT_LIMIT = 3;
/** One record per task and repeated call; read to decide whether stopping loops is worth it. */
export const LOOP_SIGNAL = 'loop-signal';
const TRACE = 'tool-trace';
const TRACE_LENGTH = 20;
const HASH_LENGTH = 16;

export interface LoopSignal {
  taskId: string;
  tool: string;
  /** How many identical calls in a row, so far. */
  repeats: number;
  /** Shadow: recorded only, the call still ran. */
  mode: 'shadow';
  firstAt: string;
  lastAt: string;
}

interface TraceEntry {
  /** The model's tool call id: a call Pi replays after a crash is the same call, not a repeat. */
  id: string;
  call: string;
  result: string;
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

/**
 * Adds one finished call to the task's trace; a run of identical calls whose result never changed is recorded as a
 * loop signal. Shadow stage: nothing is blocked or changed.
 */
export function recordToolCall(
  store: ProductStore,
  taskId: string,
  call: { id: string; name: string; arguments: unknown },
  content: unknown
): void {
  const entry: TraceEntry = { id: call.id, call: hash([call.name, call.arguments]), result: hash(content) };
  const previous = store.get<TraceEntry[]>(TRACE, taskId) ?? [];
  if (previous.at(-1)?.id === call.id) return;
  const trace = [...previous, entry].slice(-TRACE_LENGTH);
  store.put(TRACE, taskId, trace);
  let repeats = 0;
  for (let i = trace.length - 1; i >= 0 && trace[i].call === entry.call && trace[i].result === entry.result; i--) {
    repeats++;
  }
  if (repeats < LOOP_REPEAT_LIMIT) return;
  const id = `${taskId}:${entry.call}`;
  const now = new Date().toISOString();
  const known = store.get<LoopSignal>(LOOP_SIGNAL, id);
  store.put(LOOP_SIGNAL, id, {
    taskId,
    tool: call.name,
    repeats: Math.max(repeats, known?.repeats ?? 0),
    mode: 'shadow',
    firstAt: known?.firstAt ?? now,
    lastAt: now,
  } satisfies LoopSignal);
}

/** Pi's hook after every tool call; returning nothing keeps the result as it is. */
export function loopGuardHook(store: ProductStore): HookRegistration {
  return hook(ToolTask, {
    async afterTool(call, result, api, context) {
      recordToolCall(store, await runIdFor(api as RunScopeApi, context), call, result.content);
      return undefined;
    },
  });
}
