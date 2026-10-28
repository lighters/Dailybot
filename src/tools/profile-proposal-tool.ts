import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { INSTRUCTION_LIMITS } from '../bots/action-guard.js';
import { AppError, BOT_PURPOSE_MAX, PROFILE_REASON_MAX } from '../contracts/domain.js';
import type { ProposalService } from '../tasks/proposals.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

const DESCRIPTION =
  '用户纠正你的做法、希望以后都这样做时（例如“以后周报先写结论”），提议把它写进你的职责。只生成职责修改提议卡，' +
  '用户点“更新职责”后才生效；职责只说明怎么工作，不能开启联网、连接、技能或本机命令。';

export function createProfileProposalTool(options: { proposals: ProposalService }): ToolRegistration {
  const { proposals } = options;
  return defineTool({
    name: 'propose_profile_change',
    description: DESCRIPTION,
    replay: 'safe',
    // Only the role text: a card cannot carry a capability, a grant or a command mode, so it cannot change them.
    parameters: Type.Object(
      {
        instruction: Type.String({ ...INSTRUCTION_LIMITS, description: '逐字摘自本轮用户消息中提出这一要求的原文' }),
        purpose: Type.String({
          minLength: 1,
          maxLength: BOT_PURPOSE_MAX,
          description: '修改后的完整职责：在现有职责上改，保留其余内容',
        }),
        reason: Type.String({ minLength: 1, maxLength: PROFILE_REASON_MAX, description: '一句话说明为什么改' }),
      },
      { additionalProperties: false },
    ),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const result = proposals.proposeProfileChange(runId, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        // A refusal of the product's own (a guard, a stopped task) is marked so the loop guard counts it.
        const body = err instanceof AppError ? { rejected: true, reason: err.message } : { error: '职责修改暂时不可用' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
      }
    },
  });
}
