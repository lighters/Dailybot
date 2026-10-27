import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { AppError } from '../contracts/domain.js';
import {
  QUESTION_ID_MAX,
  QUESTION_MAX_ITEMS,
  QUESTION_MAX_OPTIONS,
  QUESTION_OPTION_MAX,
  QUESTION_PROMPT_MAX,
  QUESTION_TITLE_MAX,
} from '../contracts/questions.js';
import type { QuestionService } from '../tasks/questions.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

export function createQuestionTool(options: { questions: QuestionService }): ToolRegistration {
  const { questions } = options;
  return defineTool({
    name: 'ask_user',
    description:
      '缺少继续工作必需的信息（例如日期、对象、范围、二选一的决定）时，给用户发一张提问卡，用户在卡片里回答后会继续这项工作。' +
      '能从资料、记忆或对话里确定的不要问；不能用来索要密码、密钥或验证码。',
    replay: 'safe',
    parameters: Type.Object({
      title: Type.String({ minLength: 1, maxLength: QUESTION_TITLE_MAX, description: '卡片标题，说明为什么要问' }),
      questions: Type.Array(
        Type.Object({
          id: Type.String({ minLength: 1, maxLength: QUESTION_ID_MAX }),
          prompt: Type.String({ minLength: 1, maxLength: QUESTION_PROMPT_MAX }),
          kind: Type.Union([Type.Literal('choice'), Type.Literal('text')]),
          options: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: QUESTION_OPTION_MAX }), {
              minItems: 2,
              maxItems: QUESTION_MAX_OPTIONS,
            })
          ),
        }),
        { minItems: 1, maxItems: QUESTION_MAX_ITEMS }
      ),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const result = questions.ask(runId, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        // A refusal of the product's own (a guard, a stopped task) is marked so the loop guard counts it.
        const body = err instanceof AppError ? { rejected: true, reason: err.message } : { error: '提问卡暂时不可用' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
      }
    },
  });
}
