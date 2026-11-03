import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { INSTRUCTION_LIMITS } from '../bots/action-guard.js';
import { AppError } from '../contracts/domain.js';
import { PAGE_BODY_MAX, PAGE_TITLE_MAX } from '../contracts/pages.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';
import type { PageService } from '../tasks/pages.js';

const DESCRIPTION =
  '仅当当前用户明确要求创作文档或修改引用文档时发布 Page。instruction 逐字引用当前请求；' +
  'title 为标题，content 为完整 Markdown 正文。修改发布新版本而非覆写旧版；只读引用不得发布。' +
  '每个任务至多一份；成功后聊天只简短解释，不再抄正文。';
const UNAVAILABLE = '文档发布暂时不可用，请查看成果中的实际保存状态';

export function createPageTool(options: {
  pages: PageService;
  beforePagePublished?: (taskId: string) => void | Promise<void>;
  afterPagePublished?: (taskId: string) => void | Promise<void>;
}): ToolRegistration {
  return defineTool({
    name: 'publish_page',
    description: DESCRIPTION,
    replay: 'safe',
    parameters: Type.Object({
      instruction: Type.String({ ...INSTRUCTION_LIMITS, description: '逐字摘自本轮用户要求此动作的原文' }),
      title: Type.String({ minLength: 1, maxLength: PAGE_TITLE_MAX }),
      content: Type.String({ minLength: 1, maxLength: PAGE_BODY_MAX, description: '完整 Markdown 正文，不是修改摘要' }),
    }, { additionalProperties: false }),
    execute: async (args, api, ctx) => {
      try {
        const taskId = await runIdFor(api as RunScopeApi, ctx);
        await options.beforePagePublished?.(taskId);
        const page = options.pages.publish(taskId, args);
        // Product commit precedes Pi's tool receipt; safe replay returns the same immutable version after a crash.
        await options.afterPagePublished?.(taskId);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            published: true, pageId: page.id, title: page.title, version: page.version, simulated: page.page?.simulated,
          }) }],
        };
      } catch (error) {
        const reason = error instanceof AppError ? error.message : UNAVAILABLE;
        return { content: [{ type: 'text' as const, text: JSON.stringify({ rejected: true, reason }) }], isError: true };
      }
    },
  });
}
