import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { COMMAND_MAX_LENGTH, REASON_MAX_LENGTH, type ComputerCapability } from '../computer/capability.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';
import { WAITING_FOR_ANSWER } from '../contracts/questions.js';

const CWD_MAX_LENGTH = 1_000;
const UNAVAILABLE = '本机执行暂时不可用';

export function createComputerTool(options: {
  computer: ComputerCapability;
  /** The task asked the user a question card, so it runs nothing until the answer re-runs the request. */
  waiting: (runId: string) => boolean;
}): ToolRegistration {
  const { computer, waiting } = options;
  return defineTool({
    name: 'run_command',
    description:
      '在用户的这台 Mac 上运行一条 shell 命令（登录 shell，工作目录默认是用户主目录）。' +
      '按用户设置可能需要用户先确认；返回状态、退出码与输出末尾。',
    // Re-running after a crash could repeat a side effect; recovery reports the outcome as unknown instead.
    replay: 'unsafe',
    executionMode: 'sequential',
    parameters: Type.Object({
      command: Type.String({ minLength: 1, maxLength: COMMAND_MAX_LENGTH, description: '要运行的命令' }),
      reason: Type.String({
        minLength: 1,
        maxLength: REASON_MAX_LENGTH,
        description: '一句中文说明这条命令要做什么，显示在确认卡上',
      }),
      cwd: Type.Optional(Type.String({ maxLength: CWD_MAX_LENGTH, description: '工作目录，必须在用户主目录内' })),
    }),
    execute: async (args, api, ctx) => {
      try {
        const runId = await runIdFor(api as RunScopeApi, ctx);
        if (waiting(runId)) {
          const refusal = { rejected: true, reason: WAITING_FOR_ANSWER };
          return { content: [{ type: 'text' as const, text: JSON.stringify(refusal) }], isError: true };
        }
        const result = await computer.run(args, runId, api.callId, ctx.abortSignal);
        const failed = result.status !== 'succeeded' || result.error !== undefined;
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: failed };
      } catch {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: UNAVAILABLE }) }], isError: true };
      }
    },
  });
}
