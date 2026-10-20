import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { decideAction } from '../../bots/action-guard.js';
import type { TaskRecord } from '../../contracts/domain.js';
import { runIdFor, type RunScopeApi } from '../../runtime/run-scope.js';
import type { ProposalService } from '../../tasks/proposals.js';
import type { TaskService } from '../../tasks/service.js';
import { asRecord, asString, ConnectorError, type ConnectorPlugin, type ConnectorWriteTool } from './contract.js';
import type { ConnectorService } from './service.js';

const NOT_GRANTED = '这个仓库没有授权给当前助手；请在助手详情 → 能力里选择仓库';

function reply(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError };
}

function grantedRepo(task: TaskRecord, connectorId: string, args: unknown): string | undefined {
  const repo = asString(asRecord(args).repo);
  const grant = task.connectorGrants?.find(g => g.connectorId === connectorId);
  return grant?.resources.includes(repo) ? repo : undefined;
}

// The model must quote the user's request for a write, like every other guarded tool.
function withInstruction(tool: ConnectorWriteTool) {
  if (!Type.IsObject(tool.parameters)) throw new Error(`连接器写入工具 ${tool.name} 的参数必须是对象`);
  return Type.Object({
    ...tool.parameters.properties,
    instruction: Type.String({ minLength: 2, maxLength: 500, description: '逐字摘自本轮用户消息中要求这次写入的原文' }),
  });
}

/** Pi tools for every plugin. Visibility is decided by the tool registry from the task's frozen grants. */
export function createConnectorTools(options: {
  plugins: readonly ConnectorPlugin[];
  connectors: ConnectorService;
  tasks: TaskService;
  proposals: ProposalService;
}): ToolRegistration[] {
  const { plugins, connectors, tasks, proposals } = options;
  const registrations: ToolRegistration[] = [];
  for (const plugin of plugins) {
    const connectorId = plugin.manifest.id;
    for (const tool of plugin.readTools) {
      registrations.push(defineTool({
        name: tool.name,
        description: tool.description,
        replay: 'safe',
        parameters: tool.parameters,
        execute: async (args, api, ctx) => {
          const task = tasks.get(await runIdFor(api as RunScopeApi, ctx));
          const repo = grantedRepo(task, connectorId, args);
          if (!repo) return reply({ error: NOT_GRANTED }, true);
          try {
            const http = await connectors.http(connectorId);
            const result = await tool.execute(args, { http: { getJson: http.getJson }, repo });
            return reply({ connector: plugin.manifest.name, repo, ...result });
          } catch (error) {
            if (error instanceof ConnectorError && error.kind === 'needs_reauth') connectors.markNeedsReauth(connectorId);
            return reply({ error: error instanceof ConnectorError ? error.message : '连接器暂时不可用' }, true);
          }
        },
      }));
    }
    for (const tool of plugin.writeTools) {
      registrations.push(defineTool({
        name: tool.name,
        description: `${tool.description}（只会生成确认卡，用户确认后才发送）`,
        replay: 'safe',
        parameters: withInstruction(tool),
        execute: async (args, api, ctx) => {
          const runId = await runIdFor(api as RunScopeApi, ctx);
          const task = tasks.get(runId);
          const { instruction, ...rest } = asRecord(args);
          const decision = decideAction('connector.write', task.prompt, asString(instruction));
          if (decision.kind === 'reject') return reply({ rejected: true, reason: decision.reason });
          const repo = grantedRepo(task, connectorId, rest);
          if (!repo) return reply({ rejected: true, reason: NOT_GRANTED });
          const preview = tool.preview(rest);
          const summary = `${plugin.manifest.name} · ${preview.target}：${preview.title}`;
          const proposal = proposals.create({
            runId,
            taskId: task.taskId,
            botId: task.botId,
            tool: 'connector_write',
            args: { connectorId, tool: tool.name, repo, args: rest, preview },
            instruction: asString(instruction),
            summary,
          });
          return reply({ proposed: true, proposalId: proposal.proposalId, summary });
        },
      }));
    }
  }
  return registrations;
}
