import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { INSTRUCTION_LIMITS } from '../bots/action-guard.js';
import { AppError } from '../contracts/domain.js';
import { SKILL_BODY_MAX, SKILL_NAME_MAX, SKILL_WHEN_MAX } from '../contracts/skills.js';
import type { ProposalService } from '../tasks/proposals.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

const DESCRIPTION =
  '用户要求把一种做法保存成技能（例如“把刚才的晨报做法存成技能”）时，生成一张技能草稿卡；用户点“保存为技能”后才进入技能库，' +
  '启用给哪个助手仍由用户在助手详情里决定。';

export function createSkillProposalTool(options: { proposals: ProposalService }): ToolRegistration {
  const { proposals } = options;
  return defineTool({
    name: 'propose_skill',
    description: DESCRIPTION,
    replay: 'safe',
    parameters: Type.Object({
      instruction: Type.String({ ...INSTRUCTION_LIMITS, description: '逐字摘自本轮用户消息中要求保存技能的原文' }),
      name: Type.String({ minLength: 1, maxLength: SKILL_NAME_MAX }),
      whenToUse: Type.String({ minLength: 1, maxLength: SKILL_WHEN_MAX, description: '一句话：什么请求适用这个技能' }),
      body: Type.String({ minLength: 1, maxLength: SKILL_BODY_MAX, description: '步骤、要检查什么、输出成什么样' }),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const result = proposals.proposeSkill(runId, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        // A refusal of the product's own (a guard, a stopped task) is marked so the loop guard counts it.
        const body = err instanceof AppError ? { rejected: true, reason: err.message } : { error: '技能草稿暂时不可用' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
      }
    },
  });
}
