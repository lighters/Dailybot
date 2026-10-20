import type { AgentEventStream, EntryRecord } from '@earendil-works/pi-durable';
import type { TaskStep } from '../contracts/events.js';
import { visibleReplyText } from './reply-text.js';

const LABELS: Readonly<Record<string, string>> = {
  library_search: '检索资料',
  library_read: '读取资料',
  web_search: '联网搜索',
  web_fetch: '读取网页',
  weather_forecast: '查询天气',
  run_command: '运行命令',
  propose_memory: '提议记忆',
  manage_routine: '管理计划',
  create_bot: '创建 Bot',
  delegate_to_bot: '交给专业 Bot',
  simulate_work: '模拟处理',
};

export function toolLabel(toolName: string): string {
  return LABELS[toolName] ?? toolName;
}

// Guarded tools answer a refusal as a normal result so the model reads the reason; the step still did not happen.
function refusedAction(text: string): boolean {
  if (!text.startsWith('{"rejected":true')) return false;
  try {
    const data: unknown = JSON.parse(text);
    return typeof data === 'object' && data !== null && 'rejected' in data && data.rejected === true;
  } catch {
    return false;
  }
}

function hasToolResultError(entry: EntryRecord | undefined): boolean {
  if (!entry) return true;
  if (!entry.model) return false;
  for (const message of entry.model) {
    if (message.role !== 'toolResult') continue;
    if ('isError' in message && Boolean(message.isError)) return true;
    if (message.content.some(part => part.type === 'text' && refusedAction(part.text))) return true;
  }
  return false;
}

export type DeltaSink = (delta: { taskId: string; text: string }) => void;

export function projectSteps(
  stream: AgentEventStream,
  sink: (step: TaskStep) => void,
  onDelta?: DeltaSink
): void;
export function projectSteps(
  taskId: string,
  stream: AgentEventStream,
  sink: (step: TaskStep) => void,
  onDelta?: DeltaSink
): void;
export function projectSteps(
  first: AgentEventStream | string,
  second: AgentEventStream | ((step: TaskStep) => void),
  third?: ((step: TaskStep) => void) | DeltaSink,
  fourth?: DeltaSink
): void {
  const taskId = typeof first === 'string' ? first : '';
  const stream = typeof first === 'string' ? (second as AgentEventStream) : first;
  const sink = typeof first === 'string'
    ? (third as (step: TaskStep) => void)
    : (second as (step: TaskStep) => void);
  const onDelta = typeof first === 'string'
    ? fourth
    : (third as DeltaSink | undefined);

  const steps = new Map<string, TaskStep>();
  const contentBlocks = new Map<number, string>();

  const computeText = () =>
    visibleReplyText(
      Array.from(contentBlocks.entries())
        .sort((a, b) => a[0] - b[0])
        .map(e => e[1])
        .join('')
    );

  stream.start(async events => {
    for (const event of events) {
      if (event.type === 'snapshot') {
        if (event.generation?.message?.role === 'assistant') {
          contentBlocks.clear();
          event.generation.message.content.forEach((block, idx) => {
            if (block.type === 'text') {
              contentBlocks.set(idx, block.text);
            }
          });
          const text = computeText();
          if (text) onDelta?.({ taskId, text });
        }
        continue;
      }
      if (event.type === 'message_start') {
        if (event.message.role === 'assistant') {
          contentBlocks.clear();
          event.message.content.forEach((block, idx) => {
            if (block.type === 'text') {
              contentBlocks.set(idx, block.text);
            }
          });
          const text = computeText();
          if (text) onDelta?.({ taskId, text });
        }
      } else if (event.type === 'message_update') {
        for (const change of event.changes) {
          if (change.type === 'text_start') {
            const blockText =
              'text' in change.block && typeof change.block.text === 'string'
                ? change.block.text
                : '';
            contentBlocks.set(change.contentIndex, blockText);
          } else if (change.type === 'text_delta') {
            const prev = contentBlocks.get(change.contentIndex) ?? '';
            contentBlocks.set(change.contentIndex, prev + change.delta);
          } else if (change.type === 'block') {
            if (change.block.type === 'text') {
              contentBlocks.set(change.contentIndex, change.block.text);
            } else {
              contentBlocks.delete(change.contentIndex);
            }
          } else if (change.type === 'message') {
            contentBlocks.clear();
            change.message.content.forEach((block, idx) => {
              if (block.type === 'text') {
                contentBlocks.set(idx, block.text);
              }
            });
          }
        }
        const text = computeText();
        if (text) onDelta?.({ taskId, text });
      } else if (event.type === 'message_end' || event.type === 'turn_end') {
        contentBlocks.clear();
      } else if (event.type === 'tool_execution_start') {
        const step: TaskStep = {
          taskId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          label: toolLabel(event.toolName),
          status: 'running',
          startedAt: new Date().toISOString(),
        };
        steps.set(event.toolCallId, step);
        sink(step);
      } else if (event.type === 'tool_execution_end') {
        const existing = steps.get(event.toolCallId);
        const isError = hasToolResultError(event.entry);
        const startedAt = existing?.startedAt ?? new Date().toISOString();
        const updated: TaskStep = {
          taskId: existing?.taskId ?? taskId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          label: toolLabel(event.toolName),
          status: isError ? 'failed' : 'succeeded',
          startedAt,
          finishedAt: new Date().toISOString(),
        };
        steps.set(event.toolCallId, updated);
        sink(updated);
      }
    }
  });
}
