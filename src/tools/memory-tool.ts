import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { INSTRUCTION_LIMITS } from '../bots/action-guard.js';
import { AppError } from '../contracts/domain.js';
import { MEMORY_MAX_CHARACTERS } from '../contracts/memory.js';
import type { ProposalService } from '../tasks/proposals.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

export function createMemoryTool(options: { proposals: ProposalService }): ToolRegistration {
  const { proposals } = options;
  return defineTool({
    name: 'propose_memory',
    description:
      '提议记住用户本轮亲口说出的、以后会反复用到的事实（所在城市、称呼、工作偏好）。只生成待确认的记忆卡，用户点确认后才保存。',
    replay: 'safe',
    parameters: Type.Object({
      content: Type.String({
        minLength: 1,
        maxLength: MEMORY_MAX_CHARACTERS,
        description: '要记住的内容，用用户的说法',
      }),
      instruction: Type.String({
        ...INSTRUCTION_LIMITS,
        description: '逐字摘自本轮用户消息；如果本轮是提问卡的回答，直接填用户的答案原文。',
      }),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const result = proposals.proposeMemory(runId, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        // A refusal of the product's own (a guard, a stopped task) is marked so the loop guard counts it.
        const body = err instanceof AppError ? { rejected: true, reason: err.message } : { error: '记忆提议暂时不可用' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
      }
    },
  });
}
