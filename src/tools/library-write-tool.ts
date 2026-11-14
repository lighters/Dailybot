import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { INSTRUCTION_LIMITS } from '../bots/action-guard.js';
import { AppError } from '../contracts/domain.js';
import type { ProposalService } from '../tasks/proposals.js';
import {
  LIBRARY_NOTE_CHARACTERS, LIBRARY_NOTE_ID_CHARACTERS, LIBRARY_TITLE_CHARACTERS,
} from '../contracts/library-context.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

const DESCRIPTION =
  '用户要求把内容存进资料（例如“把纪要存到资料里”“更新待办清单”）时，生成一张资料草稿卡，用户看过并点“保存到资料”后才写入。' +
  '更新已有资料时传 noteId（只能是本轮资料快照里的资料），content 写完整的新版本。';

export function createLibraryWriteTool(options: { proposals: ProposalService }): ToolRegistration {
  const { proposals } = options;
  return defineTool({
    name: 'library_write',
    description: DESCRIPTION,
    replay: 'safe',
    parameters: Type.Object({
      instruction: Type.String({ ...INSTRUCTION_LIMITS, description: '逐字摘自本轮用户消息中要求保存的原文' }),
      title: Type.String({ minLength: 1, maxLength: LIBRARY_TITLE_CHARACTERS, description: '资料名称' }),
      content: Type.String({ minLength: 1, maxLength: LIBRARY_NOTE_CHARACTERS, description: '资料全文（Markdown）' }),
      noteId: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: LIBRARY_NOTE_ID_CHARACTERS,
          description: '要更新的资料 id，来自 librarySnapshot',
        })
      ),
    }),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const result = proposals.proposeLibraryWrite(runId, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (err) {
        // A refusal of the product's own (a guard, a stopped task) is marked so the loop guard counts it.
        const body = err instanceof AppError ? { rejected: true, reason: err.message } : { error: '资料草稿暂时不可用' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
      }
    },
  });
}
