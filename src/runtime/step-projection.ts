import type { AgentEventStream, EntryRecord } from '@earendil-works/pi-durable';
import type { TaskStep } from '../contracts/events.js';

const LABELS: Readonly<Record<string, string>> = {
  library_search: '检索资料',
  library_read: '读取资料',
  web_search: '联网搜索',
  web_fetch: '读取网页',
  manage_routine: '管理计划',
  create_bot: '创建 Bot',
  delegate_to_bot: '交给专业 Bot',
  simulate_work: '模拟处理',
};

export function toolLabel(toolName: string): string {
  return LABELS[toolName] ?? toolName;
}

function hasToolResultError(entry: EntryRecord | undefined): boolean {
  if (!entry) return true;
  if (!entry.model) return false;
  for (const message of entry.model) {
    if (message.role === 'toolResult' && 'isError' in message && Boolean(message.isError)) {
      return true;
    }
  }
  return false;
}

export function projectSteps(
  stream: AgentEventStream,
  sink: (step: TaskStep) => void
): void;
export function projectSteps(
  taskId: string,
  stream: AgentEventStream,
  sink: (step: TaskStep) => void
): void;
export function projectSteps(
  first: AgentEventStream | string,
  second: AgentEventStream | ((step: TaskStep) => void),
  third?: (step: TaskStep) => void
): void {
  const taskId = typeof first === 'string' ? first : '';
  const stream = typeof first === 'string' ? (second as AgentEventStream) : first;
  const sink = typeof first === 'string' ? third! : (second as (step: TaskStep) => void);

  const steps = new Map<string, TaskStep>();

  stream.start(async events => {
    for (const event of events) {
      if (event.type === 'snapshot') {
        continue;
      }
      if (event.type === 'tool_execution_start') {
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
