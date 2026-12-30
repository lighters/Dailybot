import { setTimeout as delay } from 'node:timers/promises';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { Type, createModels } from '@earendil-works/pi-ai';
import { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import {
  AssistantEntry,
  Harness,
  configure,
  createRegistry,
  defineExtension,
  defineTool,
  watchEvents,
  type Conversation,
  type ConversationId,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { ProductStore } from '../storage/product-store.js';
import { TaskService } from '../tasks/service.js';
import {
  AppError, BOT_NAME_MAX, BOT_PURPOSE_MAX, HANDOFF_OBJECTIVE_MAX, isLiveTask, PLAN_NAME_MAX, PLAN_PROMPT_MAX, taskDelegations,
  type DelegationReceipt,
  type TaskRecord,
} from '../contracts/domain.js';
import { NO_CLOSING_MARK } from '../contracts/group-chat.js';
import { APP_SOURCE_CHANGED } from '../contracts/app-source.js';
import { RunIndex, RunResult } from './pi-docs.js';
import { runIdFor } from './run-scope.js';
import { projectSteps, searchStepLabel } from './step-projection.js';
import { AppReads } from './app-reads.js';
import { RequestBudget, ROUTED_FAILURE_MESSAGES, ROUTER_PROVIDER_ID, payload } from './budget.js';
import type { RuntimePort } from './port.js';
import { BotService } from '../bots/service.js';
import { explicitBotCreation, fauxBotProfile } from '../bots/creation-intent.js';
import { ModelService } from '../models/service.js';
import type { ModelHealth } from '../models/routing/health.js';
import { WorkspaceService } from '../bots/workspace.js';
import {
  ROUTINE_INTERVAL_MAX, ROUTINE_INTERVAL_MIN, ROUTINE_WEEKDAY_MAX, SHANGHAI_DATE_CHARACTERS,
} from '../routines/schedule.js';
import { fauxRoutineArgs } from '../routines/faux.js';
import { MAIL_TRIGGER_FILTER_CHARACTERS } from '../routines/mail-trigger.js';
import { MAIL_MAILBOX_CHARACTERS } from '../connectors/plugins/imap/read-tools.js';
import { HandoffService, withTruncationNote } from '../tasks/handoff.js';
import { delegationGap } from '../tasks/delegation-report.js';
import { MAX_DELEGATIONS, fauxDelegationArgs } from '../bots/delegation-intent.js';
import { INSTRUCTION_LIMITS, clippedInstruction, decideAction, type GuardDecision, type GuardedAction } from '../bots/action-guard.js';
import { ProposalService, proposalSummary } from '../tasks/proposals.js';
import { buildConversationInstructions, buildModelInput } from './instructions.js';
import { visibleReplyText } from './reply-text.js';
import { createLibraryTools } from '../tools/library-tools.js';
import { createConversationTool } from '../tools/conversation-tool.js';
import { createSkillTool } from '../tools/skill-tool.js';
import { SKILL_NAME_MAX } from '../contracts/skills.js';
import { createSkillProposalTool } from '../tools/skill-proposal-tool.js';
import { createWebTools } from '../tools/web-tools.js';
import { createWeatherTool } from '../tools/weather-tool.js';
import { createMemoryTool } from '../tools/memory-tool.js';
import { createProfileProposalTool } from '../tools/profile-proposal-tool.js';
import { createDigestTool } from '../tools/digest-tool.js';
import { createGoalTool } from '../tools/goal-tool.js';
import { createLibraryWriteTool } from '../tools/library-write-tool.js';
import { createQuestionTool } from '../tools/question-tool.js';
import type { QuestionService } from '../tasks/questions.js';
import { WAITING_FOR_ANSWER } from '../contracts/questions.js';
import { loopGuardHook } from './loop-guard.js';
import { PageService } from '../tasks/pages.js';
import { PAGE_BODY_MAX, PAGE_TITLE_MAX, pageIntent } from '../contracts/pages.js';
import { createPageTool } from '../tools/page-tool.js';

// What a first-time user sees before a model is connected: not a result, what was asked, and how to make it real.
const simulatedReplyHead = (bot: string) => `（模拟回复）${bot}现在是模拟模式，没有调用真实模型，所以这不是真实结果。`;
const SIMULATED_REPLY_NEXT =
  '连接一个模型后，我会真正处理这件事：读你给的资料、查需要的信息，给出带来源的结果。在左下角账户菜单 → 模型里连接。';
const MAIL_TRIGGER_ARGUMENT =
  '用户要“新邮件一到就…”时传它（新建或修改时都可以），不再传 schedule；条件都要满足。修改时传 schedule 表示改回按时间运行';

function fauxMaterialLine(material: TaskRecord['sharedMaterial']): string {
  if (!material) return '';
  return `随交办收到材料 ${Array.from(material.content).length} 字${material.truncated ? '（只给了开头）' : ''}。\n\n`;
}

function waitingForAnswer() {
  return { content: [{ type: 'text' as const, text: JSON.stringify({ rejected: true, reason: WAITING_FOR_ANSWER }) }] };
}
import type { WeatherCapability } from '../capabilities/weather.js';
import { createComputerTool } from '../tools/computer-tool.js';
import type { ComputerCapability } from '../computer/capability.js';
import { readComputerSettings } from '../computer/settings.js';
import { allToolSpecs, assertRegistered, taskToolPlan, type ToolSpec } from '../tools/registry.js';
import type { AnyConnectorPlugin } from '../connectors/framework/contract.js';
import type { ConnectorService } from '../connectors/framework/service.js';
import { createConnectorTools } from '../connectors/framework/tools.js';
import type { WebCapability } from '../capabilities/web.js';
import type { SearchProvider } from '../connectors/search.js';

// 模拟模式 is what a user sees before connecting a model, so the summary speaks their language.
const FAUX_HANDOFF_STATUS: Record<TaskRecord['status'], string> = {
  queued: '还没开始', running: '还在进行', succeeded: '已完成', failed: '没有完成', cancelled: '已停止',
};

/**
 * A group message authorizes a handoff only by its @: then the call must name exactly those members in that order.
 * Without @ the host may only propose one, to members of the group, for the user to confirm.
 */
function groupDelegation(task: TaskRecord, botIds: readonly string[], instruction: string): GuardDecision {
  const members = new Set((task.groupMembers ?? []).map(member => member.botId));
  if (botIds.some(id => !members.has(id))) return { kind: 'reject', reason: '只能交给本群的成员' };
  const mentions = task.groupMentions ?? [];
  if (!mentions.length) {
    const decision = decideAction('delegate', task.prompt, instruction);
    return decision.kind === 'reject' ? decision : { kind: 'propose' };
  }
  if (botIds.join('\n') !== mentions.join('\n')) {
    const names = mentions.map(id => task.groupMembers?.find(member => member.botId === id)?.name ?? id).join('、');
    return { kind: 'reject', reason: `这条消息 @ 了${names}，要按这个顺序全部交给他们，不能增减` };
  }
  return { kind: 'execute' };
}

/** Faux only: the host closes a group message when two or more replied or one did not finish. */
function fauxGroupClosing(tasks: TaskService, task: TaskRecord, handoffs: readonly DelegationReceipt[]): string {
  const children = handoffs.map(handoff => tasks.get(handoff.childTaskId));
  const unfinished = children.filter(child => child.status !== 'succeeded');
  const notStarted = (task.groupMentions ?? []).length - children.length;
  if (children.length < 2 && !unfinished.length && notStarted <= 0) return NO_CLOSING_MARK;
  const lines = children.map(child => `${child.botSnapshot.name}：${FAUX_HANDOFF_STATUS[child.status]}`);
  if (notStarted > 0) lines.push(`还有 ${notStarted} 位没有开始`);
  return `模拟收尾 · ${lines.join('；')}。\n\n模拟 Provider · 仅验证本地群聊流程。`;
}

export interface TestHooks {
  afterModelResponseHeaders?: (runId: string) => void | Promise<void>;
  afterRoutineAdmission?: (runId: string) => void;
  /** A mail-triggered plan read its folder; nothing from that poll is saved yet. */
  afterMailPoll?: (routineId: string) => void;
  /** A mail-triggered run, its mail ids and the plan's folder cursor are saved. */
  afterMailAdmission?: (runId: string) => void;
  afterHandoffAdmitted?: (runId: string) => void | Promise<void>;
  afterConversation?: (runId: string) => void | Promise<void>;
  afterAdmission?: (runId: string) => void | Promise<void>;
  onToolStart?: (runId: string) => void | Promise<void>;
  beforeProjection?: (runId: string) => void | Promise<void>;
  afterCancelIntent?: (runId: string) => void | Promise<void>;
  afterBotCreated?: (runId: string) => void | Promise<void>;
  beforePagePublished?: (taskId: string) => void | Promise<void>;
  afterPagePublished?: (taskId: string) => void | Promise<void>;
  afterRoutineChanged?: (runId: string) => void | Promise<void>;
  /** A simulated request was reserved and is about to answer: the drills stop a host mid-request here. */
  beforeFauxReply?: (runId: string) => void | Promise<void>;
  tokensPerSecond?: number;
}
const context = BACKGROUND_CONTEXT;

export class PiAdapter implements RuntimePort {
  private deltaListeners = new Set<(delta: { taskId: string; text: string }) => void>();
  private inFlightDeltas = new Map<string, string>();

  onDelta(listener: (delta: { taskId: string; text: string }) => void): () => void {
    this.deltaListeners.add(listener);
    return () => {
      this.deltaListeners.delete(listener);
    };
  }

  broadcastDelta(delta: { taskId: string; text: string }): void {
    this.inFlightDeltas.set(delta.taskId, delta.text);
    for (const listener of this.deltaListeners) {
      try {
        listener(delta);
      } catch {
        // Suppress listener errors
      }
    }
  }

  activeDeltas(): { taskId: string; text: string }[] {
    return Array.from(this.inFlightDeltas.entries()).map(([taskId, text]) => ({
      taskId,
      text,
    }));
  }

  private constructor(
    readonly harness: Harness,
    private root: Conversation,
    readonly budget: RequestBudget,
    private tasks: TaskService,
    private hooks: TestHooks,
    private toolSet: ToolRegistration[],
    private store: ProductStore,
    private searchAvailable: () => boolean,
    private toolSpecs: readonly ToolSpec[],
    private appReads: AppReads,
    private pages: PageService
  ) {}
  static async open(
    path: string,
    store: ProductStore,
    tasks: TaskService,
    hooks: TestHooks = {},
    bots = new BotService(store),
    connectedModels?: ModelService,
    workspace?: WorkspaceService,
    handoffs = new HandoffService(store, tasks, bots),
    proposals = new ProposalService(store),
    web?: WebCapability,
    searchProvider?: SearchProvider,
    health?: ModelHealth,
    weather?: WeatherCapability,
    computer?: ComputerCapability,
    connectors?: { plugins: readonly AnyConnectorPlugin[]; service: ConnectorService },
    questions?: QuestionService,
    pages = new PageService(store)
  ) {
    const faux = fauxProvider(
      hooks.tokensPerSecond ? { tokensPerSecond: hooks.tokensPerSecond } : undefined
    );
    const respond: FauxResponseFactory = async (transcript, options) => {
      await delay(10, undefined, { signal: options?.signal });
      const t = payload(transcript, store);
      await hooks.beforeFauxReply?.(t.runId);
      if (t.origin === 'reply') {
        return fauxAssistantMessage(
          fauxText(`${t.routineResult?.summary ?? '计划操作已保存'}\n\n已补充回复，计划不会重复执行。`)
        );
      }
      if (t.origin === 'summary') {
        return fauxAssistantMessage(
          fauxText('模拟对话摘要：已归纳前序对话要点，包括任务规划与执行过程。')
        );
      }
      const lastMessage = transcript.messages.at(-1);
      if (t.steerFrom && lastMessage?.role !== 'toolResult') {
        return fauxAssistantMessage(
          fauxToolCall('simulate_work', { runId: t.runId }, { id: `simulate:${t.runId}` }),
          { stopReason: 'toolUse' }
        );
      }
      const intent = pageIntent(t.prompt);
      const routine = intent === 'revise' && t.pageReference?.action === 'revise' ? undefined : fauxRoutineArgs(t);
      const profile = t.origin !== 'routine' && t.botSnapshot.isMain ? fauxBotProfile(t.prompt) : undefined;
      const canPublish = ['chat', 'group', 'delegation'].includes(t.origin ?? 'chat') &&
        !explicitBotCreation(t.prompt) && !profile && !routine &&
        !t.simulationRetryOf && !t.mailSnapshot && !t.routineExecution &&
        t.pageReference?.action !== 'read' && !(t.origin === 'group' && t.groupMentions?.length);
      if (canPublish && (intent === 'create' || (intent === 'revise' && t.pageReference))) {
        if (lastMessage?.role !== 'toolResult') {
          const title = (t.pageReference?.title ?? t.prompt.replace(/^(?:请|帮我|为我)/u, '')).slice(0, PAGE_TITLE_MAX);
          const body = t.pageReference
            ? `${t.pageReference.content}\n\n## 本次修订（模拟）\n\n${t.prompt}`
            : `# ${title}\n\n（模拟文档，未调用真实模型）\n\n${t.prompt}`;
          return fauxAssistantMessage(
            fauxToolCall('publish_page', {
              instruction: clippedInstruction(t.prompt, t.prompt), title, content: body.slice(0, PAGE_BODY_MAX),
            }, { id: `page:${t.runId}` }),
            { stopReason: 'toolUse' }
          );
        }
      }
      if (t.origin === 'delegation' && lastMessage?.role !== 'toolResult') {
        return fauxAssistantMessage(
          fauxText(
            `模拟 Provider · ${t.botSnapshot.name}收到主助手交接的工作。\n\n` +
              `目标：${t.prompt}\n\n${fauxMaterialLine(t.sharedMaterial)}` +
              `本次收到 ${t.libraryContext?.length ?? 0} 项资料快照；未调用真实模型或外部工具。`
          )
        );
      }
      if (t.origin === 'group' && t.groupMentions?.length && transcript.messages.at(-1)?.role !== 'toolResult') {
        // The user's @ is the handoff: every mentioned member, in order, asked the message itself.
        const delegations = t.groupMentions.map(botId => ({ botId, objective: t.prompt }));
        // A group message may be one character ("好"); the mentions carry the hand-off, so padding is enough here.
        const instruction = clippedInstruction(t.prompt, t.prompt).padEnd(INSTRUCTION_LIMITS.minLength, '。');
        return fauxAssistantMessage(
          fauxToolCall(
            'delegate_to_bot',
            { delegations, instruction },
            { id: `handoff:${t.runId}` }
          ),
          { stopReason: 'toolUse' }
        );
      }
      if (transcript.messages.at(-1)?.role !== 'toolResult') {
        const delegation = fauxDelegationArgs(t);
        if (delegation && 'question' in delegation) return fauxAssistantMessage(fauxText(delegation.question));
        if (delegation) {
          return fauxAssistantMessage(
            fauxToolCall(
              'delegate_to_bot',
              { ...delegation, instruction: clippedInstruction(t.prompt, t.prompt) },
              { id: `handoff:${t.runId}` }
            ),
            { stopReason: 'toolUse' }
          );
        }
        if (routine && 'question' in routine) return fauxAssistantMessage(fauxText(`模拟模式：${routine.question}`));
        if (routine) {
          return fauxAssistantMessage(
            fauxToolCall(
              'manage_routine',
              JSON.parse(JSON.stringify({ ...routine, instruction: clippedInstruction(t.prompt, routine.instruction) })),
              { id: `routine:${t.runId}` }
            ),
            { stopReason: 'toolUse' }
          );
        }
        if (profile) {
          return fauxAssistantMessage(
            fauxToolCall(
              'create_bot',
              { ...profile, instruction: clippedInstruction(t.prompt, profile.instruction) },
              { id: `create:${t.runId}` }
            ),
            { stopReason: 'toolUse' }
          );
        }
        return fauxAssistantMessage(
          fauxToolCall('simulate_work', { runId: t.runId }, { id: `simulate:${t.runId}` }),
          { stopReason: 'toolUse' }
        );
      }
      const lastMsg = transcript.messages.at(-1);
      let toolData: Record<string, unknown> | undefined;
      if (lastMsg && 'content' in lastMsg && Array.isArray(lastMsg.content)) {
        for (const item of lastMsg.content) {
          if (item && typeof item === 'object' && 'text' in item && typeof (item as { text: string }).text === 'string') {
            try {
              toolData = JSON.parse((item as { text: string }).text);
            } catch {
              // Ignore non-JSON tool output
            }
          }
        }
      }
      if (toolData?.published === true && typeof toolData.pageId === 'string') {
        return fauxAssistantMessage(fauxText('文档已保存为 Page，可打开查看。内容为离线模拟，未调用真实模型。'));
      }
      if (toolData?.proposed) {
        const summary = typeof toolData.summary === 'string' ? toolData.summary : '待确认操作';
        return fauxAssistantMessage(
          fauxText(`已生成待确认操作：${summary}。\n\n请在下方卡片中确认或取消。`)
        );
      }
      if (toolData?.rejected) {
        const reason = typeof toolData.reason === 'string' ? toolData.reason : '未满足执行条件';
        return fauxAssistantMessage(fauxText(`未能执行该操作：${reason}。`));
      }
      const createdId = tasks.get(t.taskId).createdBotId;
      const receipt = tasks.get(t.taskId).routineResult;
      const handoffs = taskDelegations(tasks.get(t.taskId));
      if (t.origin === 'group' && (handoffs.length || t.groupMentions?.length)) {
        return fauxAssistantMessage(fauxText(fauxGroupClosing(tasks, t, handoffs)));
      }
      if (handoffs.length) {
        const parts = handoffs.map(handoff => {
          const child = tasks.get(handoff.childTaskId);
          return `**${handoff.botName}**：${FAUX_HANDOFF_STATUS[child.status]}\n\n${child.response ?? child.error ?? '任务未完成'}`;
        });
        return fauxAssistantMessage(fauxText(`${parts.join('\n\n')}\n\n模拟 Provider · 仅验证本地交接流程。`));
      }
      if (receipt) {
        return fauxAssistantMessage(
          fauxText(`${receipt.summary}\n\n模拟 Provider · 计划已真实保存，执行使用当前宿主模型。`)
        );
      }
      if (createdId) {
        const bot = bots.get(createdId);
        return fauxAssistantMessage(
          fauxText(
            `已创建 ${bot.name}。职责：${bot.purpose}。现在可以直接与它聊天。\n\n当前使用模拟 Provider 验证工具执行流程。`
          )
        );
      }
      const source = t.sourceContext;
      const sourceTime = source
        ? new Date(source.createdAt).toLocaleString('zh-CN', {
            timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
          })
        : '';
      const materials = source?.materials === 'snapshot' ? '当时的快照' : '最新资料';
      const memories = t.memoryContext ?? [];
      const remembered = memories.length ? `已参考 ${memories.length} 条记忆：${memories.map(m => m.content).join('；')}\n\n` : '';
      const answered = t.userAnswers
        ? `已收到你在提问卡里的回答：${t.userAnswers.items.map(i => `${i.prompt} ${i.answer}`).join('；')}\n\n`
        : '';
      // A rework keeps the previous version's body, so the simulated reply is a result in its own right.
      const basis = source ? `基于 ${sourceTime} 的上一版成果重做（资料：${materials}）：\n\n${source.response}\n\n` : '';
      const pageReference = t.pageReference
        ? `已收到文档引用 v${t.pageReference.version}（只读模拟，未分析正文）。\n\n`
        : '';
      const asked = `你交代的是：${t.prompt}\n\n`;
      // Repeating the quote is the offline evidence that a reply's quoted message reached the model.
      const quoted = t.quote
        ? `你引用了${t.quote.role === 'user' ? '你自己' : t.botSnapshot.name}说过的：` +
          `${t.quote.recalledAt ? '（消息已撤回）' : t.quote.content.slice(0, 200)}\n\n`
        : '';
      return fauxAssistantMessage(
        fauxText(
          `${simulatedReplyHead(t.botSnapshot.name)}\n\n` +
          `${asked}${quoted}${basis}${pageReference}${answered}${remembered}${SIMULATED_REPLY_NEXT}`
        )
      );
    };
    const budget = connectedModels?.budget ?? new RequestBudget(store, hooks);
    const models = connectedModels?.models ?? createModels();
    models.setProvider(budget.wrap(faux.provider, () => faux.appendResponses([respond])));
    // Registered on every start so recovered routed sessions always find their tier models.
    if (connectedModels && health) {
      models.setProvider(budget.routerProvider({ raw: connectedModels.rawProviders, models, health }));
    }
    const simulate = defineTool({ name: 'simulate_work', description: '仅模拟本地任务阶段，无外部副作用', replay: 'safe',
      parameters: Type.Object({ runId: Type.String() }),
      execute: async (args, api, ctx) => {
        const t = tasks.get(args.runId);
        // A recovered tool remains bound to its admitted run, not a caller-selected foreign task.
        const index = await api.snapshot(RunIndex, ctx);
        if (index?.runs[args.runId] !== api.conversationId) throw new Error('Task scope mismatch');
        if (t.status === 'cancelled') throw new Error('Task cancelled');
        tasks.patch(t.taskId, { phase: '模拟处理 · 可重启恢复' });
        await hooks.onToolStart?.(t.runId);
        await delay(t.delayMs, undefined, { signal: ctx.abortSignal });
        return { content: [{ type: 'text' as const, text: `模拟阶段完成：${t.runId}` }] };
      } });
    const create = defineTool({
      name: 'create_bot',
      description:
        '仅当用户当前消息明确要求创建一个 Bot 时使用。根据用户要求提取名称和职责，并必须逐字引用用户消息中的动作指令；只创建一个本地 Bot，不连接工具或创建计划。',
      replay: 'safe',
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: BOT_NAME_MAX }),
        purpose: Type.String({ minLength: 1, maxLength: BOT_PURPOSE_MAX }),
        instruction: Type.String({
          ...INSTRUCTION_LIMITS,
          description: '逐字摘自本轮用户消息中要求此动作的原文',
        }),
      }),
      execute: async (args, api, ctx) => {
        const runId = await runIdFor(api, ctx);
        const task = tasks.get(runId);
        // A replay of a Bot already created for this task still lands on it; anything new waits for the answer.
        if (task.questionId && !task.createdBotId) return waitingForAnswer();
        const decision = decideAction('create_bot', task.prompt, args.instruction);
        if (decision.kind === 'reject') {
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ rejected: true, reason: decision.reason }),
              },
            ],
          };
        }
        if (decision.kind === 'propose') {
          const summary = proposalSummary('create_bot', args, bots.list());
          const proposal = proposals.create({
            runId,
            taskId: task.taskId,
            botId: task.botId,
            tool: 'create_bot',
            args,
            instruction: args.instruction,
            summary,
          });
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  proposed: true,
                  proposalId: proposal.proposalId,
                  summary,
                }),
              },
            ],
          };
        }
        const result = bots.createForTask(runId, args);
        await hooks.afterBotCreated?.(runId);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                botId: result.bot.botId,
                name: result.bot.name,
                purpose: result.bot.purpose,
              }),
            },
          ],
        };
      },
    });
    const routine = defineTool({
      name: 'manage_routine',
      description:
        '管理当前 Bot 的定时计划。仅按照当前消息明确指示创建、列出、暂停、恢复、修改或软删除一个计划，并必须逐字引用本轮指令。时间不足或名称歧义时先询问，不猜测。',
      replay: 'safe',
      parameters: Type.Object({
        action: Type.Union(
          ['create', 'list', 'pause', 'resume', 'update', 'delete'].map(value =>
            Type.Literal(value)
          )
        ),
        routineId: Type.Optional(Type.String()),
        expectedRevision: Type.Optional(Type.Integer({ minimum: 1 })),
        until: Type.Optional(
          Type.String({
            maxLength: SHANGHAI_DATE_CHARACTERS,
            description: '最后一天执行的日期 YYYY-MM-DD（上海时间，含当天）；过了这天计划自动暂停。修改时传空字符串表示去掉截止日期',
          })
        ),
        notifyOnlyOnChange: Type.Optional(
          Type.Boolean({ description: '只在结果有变化时提醒用户（例如“有新 issue 再告诉我”）；没有变化的运行仍保存在聊天里' })
        ),
        skillName: Type.Optional(
          Type.String({ maxLength: SKILL_NAME_MAX, description: '用户要求按某个技能执行时填技能名称；修改时传空字符串表示不再指定技能' })
        ),
        name: Type.Optional(Type.String({ minLength: 1, maxLength: PLAN_NAME_MAX })),
        prompt: Type.Optional(Type.String({ minLength: 1, maxLength: PLAN_PROMPT_MAX })),
        schedule: Type.Optional(
          Type.Union([
            Type.Object({
              kind: Type.Literal('interval'),
              intervalMinutes: Type.Integer({
                minimum: ROUTINE_INTERVAL_MIN,
                maximum: ROUTINE_INTERVAL_MAX,
              }),
            }),
            Type.Object({
              kind: Type.Literal('calendar'),
              timeZone: Type.Literal('Asia/Shanghai'),
              weekdays: Type.Array(
                Type.Integer({ minimum: 0, maximum: ROUTINE_WEEKDAY_MAX }),
                { minItems: 1 }
              ),
              times: Type.Array(
                Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
                { minItems: 1 }
              ),
            }),
            Type.Object({ kind: Type.Literal('once'), at: Type.String() }),
          ])
        ),
        trigger: Type.Optional(
          Type.Object({
            mailbox: Type.String({
              minLength: 1, maxLength: MAIL_MAILBOX_CHARACTERS, description: '已授权给当前助手的邮箱文件夹名，例如 INBOX',
            }),
            to: Type.Optional(Type.String({
              maxLength: MAIL_TRIGGER_FILTER_CHARACTERS, description: '收件人地址或 +标签（如 +minutes 只匹配 me+minutes@…）',
            })),
            from: Type.Optional(Type.String({ maxLength: MAIL_TRIGGER_FILTER_CHARACTERS, description: '发件人包含的文字' })),
            subject: Type.Optional(Type.String({ maxLength: MAIL_TRIGGER_FILTER_CHARACTERS, description: '主题包含的文字' })),
          }, { description: MAIL_TRIGGER_ARGUMENT }),
        ),
        instruction: Type.String({
          ...INSTRUCTION_LIMITS,
          description: '逐字摘自本轮用户消息中要求此动作的原文',
        }),
      }),
      execute: async (args, api, ctx) => {
        if (!workspace) throw new Error('Routine service unavailable');
        const runId = await runIdFor(api, ctx);
        const task = tasks.get(runId);
        if (task.questionId && !task.routineResult) return waitingForAnswer();
        const guardedAction = `routine.${args.action}` as const;
        const decided = decideAction(guardedAction, task.prompt, args.instruction);
        const unready = decided.kind === 'reject' ? undefined : workspace.mailTriggerProblem(task.botId, args);
        // Starting or stopping to watch a mailbox others write into is always shown on a card first, however explicit;
        // so is any change a confirmed hand-off card's words ask for, which are the main assistant's, not the user's.
        const mailChange = args.trigger !== undefined || workspace.leavesMail(task.botId, args);
        const cardWords = Boolean(task.fromCard) && args.action !== 'list';
        const decision = unready
          ? { kind: 'reject' as const, reason: unready }
          : (mailChange || cardWords) && decided.kind === 'execute' ? { kind: 'propose' as const } : decided;
        if (decision.kind === 'reject') {
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ rejected: true, reason: decision.reason }),
              },
            ],
          };
        }
        if (decision.kind === 'propose') {
          const summary = proposalSummary('manage_routine', args, bots.list(), task.routineContext);
          const proposal = proposals.create({
            runId,
            taskId: task.taskId,
            botId: task.botId,
            tool: 'manage_routine',
            args,
            instruction: args.instruction,
            summary,
          });
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  proposed: true,
                  proposalId: proposal.proposalId,
                  summary,
                }),
              },
            ],
          };
        }
        const result = workspace.executeForTask(runId, args);
        await hooks.afterRoutineChanged?.(runId);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        };
      },
    });
    const delegate = defineTool({
      name: 'delegate_to_bot',
      description:
        `仅当主助手本轮用户明确交给已有专业Bot时使用。按用户点名的顺序在delegations里列出每位Bot（最多${MAX_DELEGATIONS}位）和交给它的具体目标，` +
        '并必须逐字引用本轮指令；它们依次执行，后一位能看到前面的结果。不递归、不创建新Bot。工具等待全部结果，失败须如实报告。',
      replay: 'safe',
      parameters: Type.Object({
        delegations: Type.Array(
          Type.Object({
            botId: Type.String(),
            objective: Type.String({ minLength: 1, maxLength: HANDOFF_OBJECTIVE_MAX }),
          }),
          { minItems: 1, maxItems: MAX_DELEGATIONS }
        ),
        instruction: Type.String({
          ...INSTRUCTION_LIMITS,
          description: '逐字摘自本轮用户消息中要求此动作的原文',
        }),
      }),
      execute: async (args, api, ctx) => {
        const runId = await runIdFor(api, ctx);
        const task = tasks.get(runId);
        if (task.questionId && !taskDelegations(task).length) return waitingForAnswer();
        // Checked before a card is made too: a card naming one assistant twice would send it two messages.
        const botIds = args.delegations.map(delegation => delegation.botId);
        if (new Set(botIds).size !== botIds.length) {
          const reason = '同一个助手在一次交办里只能出现一次';
          return { content: [{ type: 'text' as const, text: JSON.stringify({ rejected: true, reason }) }] };
        }
        const decision = task.origin === 'group'
          ? groupDelegation(task, botIds, args.instruction)
          : decideAction('delegate', task.prompt, args.instruction);
        if (decision.kind === 'reject') {
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ rejected: true, reason: decision.reason }),
              },
            ],
          };
        }
        if (decision.kind === 'propose') {
          const summary = proposalSummary('delegate_to_bot', args, bots.list());
          const proposal = proposals.create({
            runId,
            taskId: task.taskId,
            botId: task.botId,
            tool: 'delegate_to_bot',
            args,
            instruction: args.instruction,
            summary,
          });
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  proposed: true,
                  proposalId: proposal.proposalId,
                  summary,
                }),
              },
            ],
          };
        }
        // One after another: each child is admitted only once the one before it has settled.
        const results: Record<string, unknown>[] = [];
        for (const delegation of args.delegations) {
          let child: TaskRecord;
          try {
            child = handoffs.admit(runId, delegation);
          } catch (error) {
            const parent = tasks.get(runId);
            // A stopped request still ends the run; only a refused handoff becomes a result the model reports.
            if (!(error instanceof AppError) || parent.status === 'cancelled' || parent.cancellationPending) throw error;
            // The ones before it keep their results; the ones after it never start. The reason is kept for the
            // outcome the user reads, not only for the model.
            // Keyed by member, so a tool call replayed after a restart does not add it twice.
            const others = (parent.delegationRefusals ?? []).filter(refusal => refusal.botId !== delegation.botId);
            tasks.patch(runId, { delegationRefusals: [...others, { botId: delegation.botId, reason: error.message }] });
            results.push({ botId: delegation.botId, status: 'rejected', error: error.message });
            break;
          }
          await hooks.afterHandoffAdmitted?.(runId);
          const current = await tasks.waitForSettled(child.taskId, ctx.abortSignal);
          if (tasks.get(runId).status === 'cancelled') {
            throw new Error('主任务已取消');
          }
          results.push({
            childTaskId: current.taskId,
            botId: current.botId,
            botName: current.botSnapshot.name,
            status: current.status,
            webSourceGap: delegationGap(store, current),
            response: current.response === undefined ? undefined : withTruncationNote(current, current.response),
            ...(current.responseTruncated ? { responseTruncated: true } : {}),
            error: current.error,
          });
        }
        const skipped = args.delegations.slice(results.length).map(delegation => delegation.botId);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ results, ...(skipped.length ? { notStarted: skipped } : {}) }),
            },
          ],
        };
      },
    });
    const libraryTools = createLibraryTools({ tasks, store });
    const webTools = web ? createWebTools({ web }) : [];
    const weatherTools = weather ? [createWeatherTool({ weather })] : [];
    const computerTools = computer
      ? [createComputerTool({ computer, waiting: runId => tasks.get(runId).questionId !== undefined })]
      : [];
    const appReads = new AppReads(store);
    const toolSet = [
      simulate,
      create,
      routine,
      delegate,
      ...libraryTools,
      createConversationTool({ tasks }),
      createSkillTool({ tasks }),
      ...webTools,
      ...weatherTools,
      ...computerTools,
      createMemoryTool({ proposals }),
      createLibraryWriteTool({ proposals }),
      createSkillProposalTool({ proposals }),
      createProfileProposalTool({ proposals }),
      createDigestTool({ tasks }),
      createPageTool({ pages, beforePagePublished: hooks.beforePagePublished, afterPagePublished: hooks.afterPagePublished }),
      createGoalTool({ proposals }),
      ...(questions ? [createQuestionTool({ questions })] : []),
      ...(connectors ? createConnectorTools({
        plugins: connectors.plugins, connectors: connectors.service, tasks, proposals, appReads,
      }) : []),
    ];
    const toolSpecs = allToolSpecs(connectors?.plugins ?? []);
    assertRegistered(toolSet.map(tool => tool.name), toolSpecs);
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: 'dailybot.simulation', tools: toolSet,
        hooks: [loopGuardHook(store, new Set(toolSpecs.filter(spec => spec.effect === 'read').map(spec => spec.name)))],
      })
    );
    const harness = await Harness.open(
      await openNodeSqliteStorage(path),
      {
        models,
        registry,
        settings: {
          compaction: { enabled: false },
          retry: { maxRetries: 0 },
          stream: { timeoutMs: 90000 },
        },
        onReport: error =>
          console.error(
            '[Pi Durable]',
            error instanceof Error ? error.message : 'runtime error'
          ),
      },
      context
    );
    const root = await harness.root(context);
    return new PiAdapter(
      harness,
      root,
      budget,
      tasks,
      hooks,
      toolSet,
      store,
      // Search can be connected while the host runs, so each run asks.
      () => Boolean(searchProvider) && searchProvider?.available?.() !== false,
      toolSpecs,
      appReads,
      pages
    );
  }
  private modelFor(task: TaskRecord) {
    if (task.modelRoute?.candidates.length) return { provider: ROUTER_PROVIDER_ID, modelId: task.modelRoute.tier };
    return { provider: task.model?.providerId ?? 'faux', modelId: task.model?.modelId ?? 'faux-1' };
  }

  async run(task: TaskRecord) {
    const id = await this.root.commit(async tx => {
      const index = await tx.doc(RunIndex);
      if (index.runs[task.runId]) return index.runs[task.runId] as ConversationId;
      const child = await tx.createConversation({ ownership: { kind: 'ownerless' } });
      const live = isLiveTask(task);
      // Asked once, so the tools and the instructions agree even if search is connected meanwhile.
      const searchAvailable = this.searchAvailable();
      const { initial: visible, deferred } = taskToolPlan(
        task,
        { live, searchAvailable },
        this.toolSet.map(t => t.name),
        this.toolSpecs
      );
      if (visible.has('publish_page') && !this.pages.canOfferPublication(task)) visible.delete('publish_page');
      const tools = this.toolSet.filter(t => visible.has(t.name));
      // The instructions describe exactly the tools the model was given.
      const allowedCreate = visible.has('create_bot');
      const allowedRoutine = visible.has('manage_routine');
      const allowedDelegate = visible.has('delegate_to_bot');
      const instructions = buildConversationInstructions({
        task,
        live,
        allowedCreate,
        allowedRoutine,
        allowedDelegate,
        hasSearchProvider: searchAvailable,
        hasWeather: tools.some(t => t.name === 'weather_forecast'),
        hasComputer: tools.some(t => t.name === 'run_command'),
        computerMode: readComputerSettings(this.store).execution,
        hasMemoryProposal: tools.some(t => t.name === 'propose_memory'),
        hasQuestion: tools.some(t => t.name === 'ask_user'),
        // Grants for a connector that is no longer built in are dropped rather than described.
        connectors: (task.connectorGrants ?? []).flatMap(grant => {
          const specs = this.toolSpecs.filter(spec => spec.connector === grant.connectorId);
          if (!specs.length) return [];
          const canWrite = specs.some(spec => spec.effect === 'external_send' && visible.has(spec.name));
          const name = task.appSourceReceipt?.service ?? specs[0].connectorName ?? grant.connectorId;
          const load = deferred.has(grant.connectorId) ? grant.connectorId : undefined;
          return [{ name, resources: [...grant.resources].sort(), canWrite, load }];
        }),
        toolNames: tools.map(t => t.name),
      });
      await configure(tx, child.id, {
        model: this.modelFor(task),
        tools,
        instructions,
      });
      index.runs[task.runId] = child.id;
      return child.id;
    }, context);
    await this.hooks.afterConversation?.(task.runId);
    const conversation = (await this.harness.conversation(id, context))!;
    const saved = await conversation.commit(tx => tx.doc(RunResult, id).then(doc => ({ status: doc.status, response: doc.response, error: doc.error })), context);
    if (saved.status !== 'pending') return { conversationId: String(id), ...saved, status: saved.status as 'succeeded' | 'failed' };
    this.tasks.patch(task.taskId, { conversationId: String(id) });
    const watcher = await watchEvents(this.harness, id, context);
    this.appReads.open(task);
    projectSteps(
      task.taskId,
      watcher,
      (step, entry) => {
        // Connector tools come from plugins, so the label is looked up in this host's own specs.
        const label = searchStepLabel(step, entry) ?? this.toolSpecs.find(spec => spec.name === step.toolName)?.label ?? step.label;
        const appRead = this.appReads.finish(step, entry);
        this.store.put('task-step', `${task.taskId}:${step.toolCallId}`, { ...step, label, ...(appRead ? { appRead } : {}) });
      },
      delta => {
        this.broadcastDelta(delta);
      }
    );
    let settled;
    try {
      const submission = await conversation.submit(
        { type: 'input', content: buildModelInput(task), requestId: `run:${task.runId}:revision:${task.revision}` },
        context
      );
      await this.hooks.afterAdmission?.(task.runId);
      settled = await submission.wait(context);
    } finally {
      this.inFlightDeltas.delete(task.taskId);
      await watcher.stop().finally(() => this.appReads.close(task.taskId));
    }
    let response = ''; let error = '';
    if (settled.status === 'done' && settled.type === 'input') {
      const entry = await conversation.commit(tx => tx.entry(AssistantEntry, settled.answer), context);
      const text = entry?.model?.flatMap(m => m.role === 'assistant' ? m.content.filter(c => c.type === 'text').map(c => c.text) : []);
      response = visibleReplyText(text?.join('\n') ?? '');
      if (!response) error = '模型回复为空';
    } else {
      const detail = settled.detail;
      error = detail === 'Connection error.' ? '模型连接失败，请检查网络后重新发送'
        : detail === '模型调用预算已用完' || detail === '主助手与专业 Bot 的共享模型调用预算已用完' || detail === '真实模型请求已暂停，请调整每日预算' || (typeof detail === 'string' && /^已达到今日 \d+ 次真实模型请求上限（北京时间）$/u.test(detail)) ? detail
        : typeof detail === 'string' && (detail === APP_SOURCE_CHANGED || ROUTED_FAILURE_MESSAGES.has(detail)) ? detail
        : settled.reason ?? '任务未得到回复';
    }
    const status = error ? 'failed' as const : 'succeeded' as const;
    await conversation.commit(async tx => { const result = await tx.doc(RunResult, id); result.status = status; result.response = response; result.error = error; }, context);
    return { conversationId: String(id), status, response, error };
  }
  async cancel(runId: string) {
    const index = await this.harness.snapshot(RunIndex, context);
    const id = index?.runs[runId]; if (id) await (await this.harness.conversation(id as ConversationId, context))?.abort(context);
  }
  async mappingCount() { return Object.keys((await this.harness.snapshot(RunIndex, context))?.runs ?? {}).length; }
  async close() { await this.harness.close(context); }
}
