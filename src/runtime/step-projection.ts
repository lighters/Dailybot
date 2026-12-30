import type { AgentEventStream, EntryRecord } from '@earendil-works/pi-durable';
import type { TaskStep } from '../contracts/events.js';
import { visibleReplyText } from './reply-text.js';
import { toolLabel } from '../tools/registry.js';
import { isRecord } from '../connectors/framework/contract.js';

const SEARCH_NAMES = new Map([
  ['tavily', 'Tavily'], ['brave', 'Brave'], ['deepseek', 'DeepSeek'], ['minimax', 'MiniMax'], ['zhipu', '智谱'], ['exa', 'Exa'],
]);

/** Only the host's result for this tool call. Neither the query nor a search hit is a verified page. */
export function searchStepLabel(step: TaskStep, entry?: EntryRecord): string | undefined {
  if (step.toolName !== 'web_search') return;
  const result = entry?.model?.find(message => message.role === 'toolResult'
    && message.toolCallId === step.toolCallId && message.toolName === step.toolName);
  if (result?.role !== 'toolResult' || result.content[0]?.type !== 'text') return;
  try {
    const data: unknown = JSON.parse(result.content[0].text);
    if (!isRecord(data)) return;
    if (step.status === 'failed' && data.code === 'exa_rate_limit') return '联网搜索 · Exa 已限流';
    const provider = typeof data.provider === 'string' && SEARCH_NAMES.get(data.provider);
    if (provider && step.status === 'succeeded' && Array.isArray(data.hits)) {
      return '联网搜索 · ' + provider + ' · ' + data.hits.length + ' 条候选';
    }
  } catch { /* Earlier results may not be structured. Keep the registered label. */ }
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
  taskId: string,
  stream: AgentEventStream,
  sink: (step: TaskStep, entry?: EntryRecord) => void,
  onDelta?: DeltaSink
): void {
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
        sink(updated, event.entry);
      }
    }
  });
}
