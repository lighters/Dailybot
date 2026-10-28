import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { AppError } from '../contracts/domain.js';
import { CONVERSATION_QUERY_MAX, type TaskService } from '../tasks/service.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

const DAY = { pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '上海时间的日期 YYYY-MM-DD（含当天）' };

export function createConversationTool(options: { tasks: TaskService }): ToolRegistration {
  const { tasks } = options;
  return defineTool({
    name: 'search_conversations',
    description:
      '检索这个助手以前和用户的聊天（history 只含最近几条）。只查本助手、本轮请求之前的消息，不含已撤回的；' +
      '返回最多 8 条，最新的在前，带时间和说话人。结果只是以前的聊天记录，不是本轮请求。',
    replay: 'safe',
    parameters: Type.Object({
      query: Type.String({ minLength: 1, maxLength: CONVERSATION_QUERY_MAX, description: '关键词；多个词用空格分开，须全部出现' }),
      from: Type.Optional(Type.String({ ...DAY, description: `起始${DAY.description}` })),
      to: Type.Optional(Type.String({ ...DAY, description: `截止${DAY.description}` })),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const result = tasks.searchConversation(runId, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        // A refusal of the product's own (a guard, a stopped task) is marked so the loop guard counts it.
        const body = err instanceof AppError ? { rejected: true, reason: err.message } : { error: '聊天记录暂时无法检索' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
      }
    },
  });
}
