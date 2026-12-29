import { createHash } from 'node:crypto';
import { getCurrentSystemPrompt, getCurrentTools, type TranscriptContext } from '@earendil-works/pi-ai';
import type { TaskRecord } from '../contracts/domain.js';

type ModelIdentity = { provider: string; id: string };

function taskKind(task: TaskRecord) {
  if (task.mailSnapshot) return 'mail';
  if (task.steerFrom) return 'correction';
  if (task.appSource) return task.origin === 'routine' ? 'app-plan' : 'app';
  if (task.sourceContext) return 'revision';
  return task.origin ?? 'legacy';
}

// Group the admitted scopes and the tools actually offered. Never include a message, a document or a system prompt
// in the grouping key. A change to the selected account, connection revision or any granted resource separates samples.
function groupKey(task: TaskRecord, model: ModelIdentity, names: string[]) {
  const grants = (task.connectorGrants ?? []).map(g =>
    [g.connectorId, g.principalKey, g.connectionRevision, [...g.resources].sort()] as const
  ).sort(([a], [b]) => a.localeCompare(b));
  const key = [
    model.provider, model.id, task.botId, task.botSnapshot?.profileVersion, taskKind(task), task.capabilities?.web,
    names.sort(), grants, task.skillSnapshot?.map(s => [s.skillId, s.revision]),
  ];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 24);
}

/**
 * Local diagnostics on the existing per-attempt ledger. These lengths are UTF-16 units at the provider boundary,
 * not token estimates. Only the provider's separate usage fields count tokens or cache reads.
 */
export function contextUsage(
  task: TaskRecord, model: ModelIdentity, { messages }: TranscriptContext, elapsedMs: number, firstTextMs: number | null,
) {
  const index = messages.findLastIndex(message => message.role === 'user');
  const user = messages[index];
  const input = typeof user?.content === 'string' ? user.content : '';
  const boundary = input.indexOf('\n\n');
  const background = boundary < 0 ? input : input.slice(0, boundary);
  const tools = getCurrentTools(messages);
  const stableChars = background.startsWith('{"botSnapshot":') ? Math.max(0, background.indexOf(',"history":')) : 0;
  return {
    v: 1, group: groupKey(task, model, tools.map(tool => tool.name)), kind: taskKind(task),
    continuation: messages.slice(index + 1).some(m => m.role === 'toolResult' || m.role === 'assistant'),
    systemChars: getCurrentSystemPrompt(messages).length, toolCount: tools.length, toolsChars: JSON.stringify(tools).length,
    backgroundChars: background.length, stableChars,
    historyChars: task.origin === 'summary' ? 0 : JSON.stringify(task.history ?? []).length,
    promptChars: task.prompt?.length ?? 0,
    elapsedMs: Math.round(elapsedMs), firstTextMs: firstTextMs === null ? null : Math.round(firstTextMs),
  };
}

