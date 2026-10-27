import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { AppError } from '../contracts/domain.js';
import {
  DIGEST_ITEMS_MAX, DIGEST_TEXT_MAX, DIGEST_TITLE_MAX, DIGEST_TOPIC_MAX, DIGEST_URL_MAX,
} from '../contracts/digest.js';
import type { TaskService } from '../tasks/service.js';
import { runIdFor, type RunScopeApi } from '../runtime/run-scope.js';

const DESCRIPTION =
  '整理外部的新闻或行业动态时，把条目发布成一张动态卡：每条写主题、标题、发生了什么、与用户有什么关系（写明依据）和来源。' +
  '每轮最多发布一次；没有值得写的就不发布，在回复里说明。本轮没有用 web_fetch 读过来源并核对的写 verified=false。';

const field = (maxLength: number, description: string) => Type.String({ minLength: 1, maxLength, description });

export function createDigestTool(options: { tasks: TaskService }): ToolRegistration {
  const { tasks } = options;
  return defineTool({
    name: 'publish_digest',
    description: DESCRIPTION,
    replay: 'safe',
    parameters: Type.Object(
      {
        items: Type.Array(
          Type.Object(
            {
              topic: field(DIGEST_TOPIC_MAX, '主题，例如“AI 编程助手”'),
              title: field(DIGEST_TITLE_MAX, '一句话标题'),
              body: field(DIGEST_TEXT_MAX, '发生了什么，只写来源里有的事实'),
              why: field(DIGEST_TEXT_MAX, '与用户有什么关系，并写明依据（哪份资料或用户说过的哪句话）'),
              source: Type.Object(
                {
                  url: field(DIGEST_URL_MAX, '来源链接，http 或 https'),
                  firsthand: Type.Boolean({ description: '是否是事实的发布方（官方说明、公告），而不是转述' }),
                  verified: Type.Boolean({ description: '本轮是否已用 web_fetch 读过来源并核对这条；没读过的一律显示为未核实' }),
                  date: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '来源日期 YYYY-MM-DD' })),
                },
                { additionalProperties: false },
              ),
            },
            { additionalProperties: false },
          ),
          { minItems: 1, maxItems: DIGEST_ITEMS_MAX },
        ),
      },
      { additionalProperties: false },
    ),
    execute: async (args, api, ctx) => {
      const runId = await runIdFor(api as RunScopeApi, ctx);
      try {
        const task = tasks.publishDigest(runId, args.items);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ published: task.digest?.length ?? 0 }) }] };
      } catch (err) {
        const error = err instanceof AppError ? err.message : '动态暂时不可用';
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error }) }], isError: true };
      }
    },
  });
}
