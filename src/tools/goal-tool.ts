import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { INSTRUCTION_LIMITS } from '../bots/action-guard.js';
import { AppError } from '../contracts/domain.js';
import { GOAL_FIELD_MAX, GOAL_TITLE_MAX } from '../contracts/goals.js';
import type { ProposalService } from '../tasks/proposals.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

const DESCRIPTION =
  '用户要你持续推进一件事时（例如“帮我持续跟进……，每周出一页纸，直到我说停”），提议把它记成目标。只生成目标提议卡，' +
  '用户点“创建目标”后才生效；目标不授予任何权限，定时运行仍要另建计划。';

export function createGoalTool(options: { proposals: ProposalService }): ToolRegistration {
  const { proposals } = options;
  return defineTool({
    name: 'propose_goal',
    description: DESCRIPTION,
    replay: 'safe',
    parameters: Type.Object(
      {
        instruction: Type.String({ ...INSTRUCTION_LIMITS, description: '逐字摘自本轮用户消息中要求持续推进的原文' }),
        title: Type.String({ minLength: 1, maxLength: GOAL_TITLE_MAX, description: '一句话的目标' }),
        doneWhen: Type.String({ minLength: 1, maxLength: GOAL_FIELD_MAX, description: '什么时候算完成，用用户的说法' }),
        deliverable: Type.String({ minLength: 1, maxLength: GOAL_FIELD_MAX, description: '每次交付什么' }),
        nextStep: Type.String({ minLength: 1, maxLength: GOAL_FIELD_MAX, description: '确认后先做的第一步' }),
      },
      { additionalProperties: false },
    ),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const result = proposals.proposeGoal(runId, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        const error = err instanceof AppError ? err.message : '目标提议暂时不可用';
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error }) }], isError: true };
      }
    },
  });
}
