import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { AppError } from '../contracts/domain.js';
import type { TaskService } from '../tasks/service.js';
import { readSkill } from '../skills/service.js';
import { SKILL_ID_MAX } from '../contracts/skills.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

export function createSkillTool(options: { tasks: TaskService }): ToolRegistration {
  const { tasks } = options;
  return defineTool({
    name: 'use_skill',
    description: '读取一个已启用技能的完整做法（步骤、检查项、输出要求），按它完成本轮工作。只能读取提示词里列出的技能。',
    replay: 'safe',
    parameters: Type.Object({ skillId: Type.String({ minLength: 1, maxLength: SKILL_ID_MAX }) }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const skill = readSkill(tasks.get(runId), args.skillId);
        return { content: [{ type: 'text' as const, text: JSON.stringify(skill) }] };
      } catch (err) {
        // A refusal of the product's own (a guard, a stopped task) is marked so the loop guard counts it.
        const body = err instanceof AppError ? { rejected: true, reason: err.message } : { error: '技能暂时无法读取' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
      }
    },
  });
}
