import { Type, type TSchema } from '@earendil-works/pi-ai';
import { WAITING_FOR_ANSWER } from '../../contracts/questions.js';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { INSTRUCTION_LIMITS, decideAction } from '../../bots/action-guard.js';
import { isLiveTask, type TaskRecord } from '../../contracts/domain.js';
import { allToolSpecs, LOAD_APP_TOOLS, taskToolPlan } from '../../tools/registry.js';
import type { AppReads } from '../../runtime/app-reads.js';
import { runIdFor, type RunScopeApi } from '../../runtime/run-scope.js';
import type { ProposalService } from '../../tasks/proposals.js';
import type { TaskService } from '../../tasks/service.js';
import {
  asRecord,
  asString,
  ConnectorError,
  ConnectorRefusal,
  editableField,
  resourceFits,
  resourceParameter,
  type AnyConnectorPlugin,
  type ConnectorResourceKind,
  type ConnectorToolResult,
} from './contract.js';
import type { ConnectorService } from './service.js';

/** One request rarely needs more; a model looping on writes stops here instead of flooding the chat with cards. */
const MAX_PENDING_WRITES = 3;
const CONNECTOR_ID_LIMIT = 80;
const notGranted = (label: string): string => `这个${label}没有授权给当前助手或超出本次范围。请在插件市场选择${label}。`;

function reply(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError };
}

// Frozen at admission so later edits cannot widen a task, and checked again now so a revocation narrows it at once.
function grantedRepo(
  task: TaskRecord,
  connectors: ConnectorService,
  plugin: AnyConnectorPlugin,
  tool: { resource?: ConnectorResourceKind },
  args: unknown
): string | undefined {
  const connectorId = plugin.manifest.id;
  const repo = asString(asRecord(args)[resourceParameter(plugin, tool)]);
  if (!resourceFits(plugin, tool, repo)) return undefined;
  const frozen = task.connectorGrants?.find(g => g.connectorId === connectorId);
  return frozen?.resources.includes(repo) && connectors.matchesBinding(connectorId, frozen)
    && connectors.grantedNow(task.botId, connectorId, repo) ? repo : undefined;
}

// The model must quote the user's request for a write, like every other guarded tool.
function withInstruction(tool: { name: string; parameters: TSchema }) {
  if (!Type.IsObject(tool.parameters)) throw new Error(`连接器写入工具 ${tool.name} 的参数必须是对象`);
  return Type.Object({
    ...tool.parameters.properties,
    instruction: Type.String({ ...INSTRUCTION_LIMITS, description: '逐字摘自本轮用户消息中要求这次写入的原文' }),
  });
}

/** The same write call: `edit` only describes the card and was added later (R4-09), so it is left out. */
function sameCall(saved: Record<string, unknown>, next: Record<string, unknown>): boolean {
  const { edit: _savedEdit, connection: savedConnection, ...savedCall } = saved;
  const { edit: _nextEdit, connection: nextConnection, ...nextCall } = next;
  if (savedConnection && JSON.stringify(savedConnection) !== JSON.stringify(nextConnection)) return false;
  return JSON.stringify(savedCall) === JSON.stringify(nextCall);
}

/** Pi tools for every plugin. Visibility is decided by the tool registry from the task's frozen grants. */
export function createConnectorTools(options: {
  plugins: readonly AnyConnectorPlugin[];
  connectors: ConnectorService;
  tasks: TaskService;
  proposals: ProposalService;
  appReads: AppReads;
}): ToolRegistration[] {
  const { plugins, connectors, tasks, proposals } = options;
  const specs = allToolSpecs(plugins);
  const registrations: ToolRegistration[] = [defineTool({
    name: LOAD_APP_TOOLS,
    description: '按已列出的应用标识加载该应用的读取工具。不会读取内容、增加权限或执行写入。',
    replay: 'safe',
    parameters: Type.Object({ connector: Type.String({ minLength: 1, maxLength: CONNECTOR_ID_LIMIT }) }),
    execute: async ({ connector }, api, ctx) => {
      const id = await runIdFor(api as RunScopeApi, ctx);
      const agent = await api.agent(ctx);
      const task = tasks.get(id);
      const denied = () => reply({ rejected: true, reason: '此应用未列出或权限已变化，请检查原连接和授权范围。' }, true);
      if (ctx.abortSignal?.aborted || task.status !== 'running' || task.cancellationPending || task.questionId
        || !agent.tools.some(t => t.name === LOAD_APP_TOOLS)) return denied();
      // Ignore any model-supplied tool names. Only host-registered, previously deferred reads can enter this run.
      const plan = taskToolPlan(task, { live: isLiveTask(task), searchAvailable: false }, registrations.map(t => t.name), specs);
      const reads = plan.deferred.get(connector);
      const grant = task.connectorGrants?.find(g => g.connectorId === connector);
      if (!reads || !grant || !connectors.matchesBinding(connector, grant)) return denied();
      const current = grant.resources.filter(resource => connectors.grantedNow(task.botId, connector, resource));
      const names = reads.filter(s => s.effect === 'read' && current.some(r => s.acceptsSource?.(r))).map(s => s.name);
      if (!names.length) return denied();
      return { ...reply({ connector, tools: names }), control: { addTools: names } };
    },
  })];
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
          const repo = grantedRepo(task, connectors, plugin, tool, args);
          let result: ConnectorToolResult | undefined;
          try {
            if (!repo) return reply({ rejected: true, reason: notGranted(plugin.manifest.resource.label) }, true);
            const frozen = task.connectorGrants?.find(grant => grant.connectorId === connectorId);
            const connector = connectors.serviceName(connectorId);
            result = await connectors.read(connectorId, tool.name, args, repo, ctx.abortSignal, {
              botId: task.botId, principalKey: frozen?.principalKey, connectionRevision: frozen?.connectionRevision,
            });
            const { coverage: _coverage, ...content } = result;
            return reply({ connector, repo, ...content });
          } catch (error) {
            if (error instanceof ConnectorError && error.kind === 'needs_reauth') {
              const frozen = task.connectorGrants?.find(grant => grant.connectorId === connectorId);
              if (frozen && connectors.matchesBinding(connectorId, frozen)) connectors.markNeedsReauth(connectorId);
            }
            if (error instanceof ConnectorRefusal) return reply({ rejected: true, reason: error.message }, true);
            return reply({ error: error instanceof ConnectorError ? error.message : '连接器暂时不可用' }, true);
          } finally {
            options.appReads.record(task, api, plugin, tool, args, result);
          }
        },
      }));
    }
    for (const tool of plugin.writeTools) {
      // Resolved at startup, so a plugin that names an unbounded or missing parameter fails before any card exists.
      const editable = editableField(tool);
      registrations.push(defineTool({
        name: tool.name,
        description: `${tool.description}（只会生成确认卡，用户确认后才发送）`,
        replay: 'safe',
        parameters: withInstruction(tool),
        execute: async (args, api, ctx) => {
          const runId = await runIdFor(api as RunScopeApi, ctx);
          const task = tasks.get(runId);
          // Only the user's own chat may ask to send something outside; scheduled and delegated runs never can.
          if (task.appSource) return reply({ rejected: true, reason: '本次所选应用资料仅供读取' });
          if (task.origin && task.origin !== 'chat') return reply({ rejected: true, reason: '只有你在聊天里的请求可以发起写入' });
          if (task.questionId) return reply({ rejected: true, reason: WAITING_FOR_ANSWER });
          const { instruction, ...rest } = asRecord(args);
          const decision = decideAction('connector.write', task.prompt, asString(instruction));
          if (decision.kind === 'reject') return reply({ rejected: true, reason: decision.reason });
          const repo = grantedRepo(task, connectors, plugin, tool, rest);
          if (!repo) return reply({ rejected: true, reason: notGranted(plugin.manifest.resource.label) });
          const name = connectors.serviceName(connectorId);
          const preview = tool.preview(rest, name);
          const summary = `${name} · ${preview.target}：${preview.title}`;
          const edit = editable && { minLength: editable.minLength, maxLength: editable.maxLength };
          const cardArgs = {
            connectorId, tool: tool.name, repo, args: rest, preview,
            connection: connectors.binding(connectorId), ...(edit ? { edit } : {}),
          };
          const pending = proposals.listForTask(task.taskId).filter(p => p.tool === 'connector_write' && p.status === 'pending');
          // A replayed call lands on its own card, so it is not counted against the cap.
          const replay = pending.some(p => sameCall(p.args, cardArgs));
          if (pending.length >= MAX_PENDING_WRITES && !replay) {
            return reply({ rejected: true, reason: `本轮已有 ${MAX_PENDING_WRITES} 张写入确认卡等你处理，先处理它们` });
          }
          // A call replayed across an upgrade that added `edit` keeps the card it made before.
          const earlier = proposals.listForTask(task.taskId)
            .find(p => p.tool === 'connector_write' && p.runId === runId && sameCall(p.args, cardArgs));
          if (earlier) return reply({ proposed: true, proposalId: earlier.proposalId, summary: earlier.summary });
          try {
            const proposal = proposals.create({
              runId,
              taskId: task.taskId,
              botId: task.botId,
              tool: 'connector_write',
              args: cardArgs,
              instruction: asString(instruction),
              summary,
            });
            return reply({ proposed: true, proposalId: proposal.proposalId, summary });
          } catch (error) {
            return reply({ rejected: true, reason: error instanceof Error ? error.message : '没有生成确认卡' });
          }
        },
      }));
    }
  }
  return registrations;
}
