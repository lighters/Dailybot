import { createHash } from 'node:crypto';
import {
  AppError,
  text,
  type ActionProposal,
  type BotDefinition,
  type TaskRecord,
} from '../contracts/domain.js';
import { ProductStore } from '../storage/product-store.js';
import type { RoutineSchedule } from '../routines/schedule.js';
import { describeSchedule } from '../routines/schedule.js';
import type { BotService } from '../bots/service.js';
import type { WorkspaceService, RoutineArguments } from '../bots/workspace.js';
import type { TaskService } from './service.js';
import type { MemoryService } from '../bots/memory.js';
import { instructionBound, repeatsQuote } from '../bots/action-guard.js';
import { MEMORY_FULL_MESSAGE, MEMORY_MAX_CHARACTERS, MEMORY_MAX_ENTRIES } from '../contracts/memory.js';

export type MemoryProposalResult =
  | { proposed: true; proposalId: string; summary: string }
  | { rejected: true; reason: string };

export function proposalSummary(
  tool: ActionProposal['tool'],
  args: Record<string, unknown>,
  bots: BotDefinition[]
): string {
  if (tool === 'create_bot') {
    const name = typeof args.name === 'string' ? args.name.trim() : '新 Bot';
    return `创建 Bot「${name || '新 Bot'}」`;
  }

  if (tool === 'manage_routine') {
    const action = args.action as string;
    const name =
      typeof args.name === 'string'
        ? args.name.trim()
        : typeof args.routineId === 'string'
          ? args.routineId.trim()
          : '未命名计划';

    if (action === 'create') {
      const scheduleDesc = args.schedule
        ? describeSchedule(args.schedule as RoutineSchedule)
        : '';
      const until = (typeof args.until === 'string' && args.until ? ` · 截止 ${args.until}` : '') +
        (args.notifyOnlyOnChange === true ? ' · 有变化才提醒' : '');
      return scheduleDesc
        ? `创建计划「${name || '未命名计划'}」· ${scheduleDesc}${until}`
        : `创建计划「${name || '未命名计划'}」${until}`;
    }
    if (action === 'pause') return `暂停计划「${name}」`;
    if (action === 'resume') return `恢复计划「${name}」`;
    if (action === 'delete') return `删除计划「${name}」`;
    if (action === 'update') return `修改计划「${name}」`;
    if (action === 'list') return '查看例行任务';
    return `管理计划「${name}」`;
  }

  if (tool === 'delegate_to_bot') {
    const bot = bots.find(
      b => b.botId === args.botId || b.name === args.botName
    );
    const targetName =
      bot?.name ??
      (typeof args.botName === 'string' ? args.botName : '专业 Bot');
    const obj =
      typeof args.objective === 'string'
        ? args.objective.slice(0, 60)
        : '';
    return `交给「${targetName}」：${obj}`;
  }

  if (tool === 'remember') return `记住：${typeof args.content === 'string' ? args.content : ''}`;
  return '待确认操作';
}

const TASK_STOPPED = '任务已停止或请求已撤回，不能再提出操作';

export class ProposalService {
  constructor(
    private store: ProductStore,
    private bots?: BotService,
    private workspace?: WorkspaceService,
    private tasks?: TaskService,
    private memory?: MemoryService
  ) {}

  get(proposalId: string): ActionProposal {
    const proposal = this.store.get<ActionProposal>(
      'action-proposal',
      proposalId
    );
    if (!proposal) throw new AppError('提议不存在', 404);
    return proposal;
  }

  listForBot(botId: string): ActionProposal[] {
    return this.store
      .listWhere<ActionProposal>('action-proposal', { botId })
      .filter(p => !['expired'].includes(p.status));
  }

  listForTask(taskId: string): ActionProposal[] {
    const task = this.store.get<TaskRecord>('task', taskId);
    if (!task?.proposalIds?.length) return [];
    return task.proposalIds
      .map(id => this.store.get<ActionProposal>('action-proposal', id))
      .filter((p): p is ActionProposal => p !== undefined);
  }

  confirm(proposalId: string, requestId: string): ActionProposal {
    text(requestId, '请求标识', 160);
    const proposal = this.get(proposalId);
    if (proposal.status !== 'pending') {
      if (proposal.status === 'confirmed') return proposal;
      throw new AppError(`提议已处于 ${proposal.status} 状态，无法确认`, 409);
    }

    // Writes to outside services are sent by the external action service, which records an intent first.
    if (proposal.tool === 'connector_write') throw new AppError('外部写入需通过外部动作确认', 409);
    let result: ActionProposal['result'];
    if (proposal.tool === 'create_bot') {
      if (!this.bots) throw new AppError('Bot 服务不可用', 500);
      const name =
        typeof proposal.args.name === 'string'
          ? proposal.args.name
          : '新 Bot';
      const purpose =
        typeof proposal.args.purpose === 'string'
          ? proposal.args.purpose
          : '协助处理工作';
      const created = this.bots.create(
        { name, purpose },
        `proposal-create:${proposal.proposalId}`
      );
      result = {
        summary: `已创建 Bot「${created.bot.name}」`,
        botId: created.bot.botId,
      };
    } else if (proposal.tool === 'manage_routine') {
      if (!this.workspace) throw new AppError('例行计划服务不可用', 500);
      const action =
        typeof proposal.args.action === 'string'
          ? (proposal.args.action as RoutineArguments['action'])
          : 'create';
      const applied = this.workspace.applyRoutineAction(
        proposal.botId,
        {
          action,
          name:
            typeof proposal.args.name === 'string'
              ? proposal.args.name
              : undefined,
          prompt:
            typeof proposal.args.prompt === 'string'
              ? proposal.args.prompt
              : undefined,
          routineId:
            typeof proposal.args.routineId === 'string'
              ? proposal.args.routineId
              : undefined,
          expectedRevision:
            typeof proposal.args.expectedRevision === 'number'
              ? proposal.args.expectedRevision
              : undefined,
          schedule: proposal.args.schedule as RoutineArguments['schedule'],
          until: typeof proposal.args.until === 'string' ? proposal.args.until : undefined,
          notifyOnlyOnChange: typeof proposal.args.notifyOnlyOnChange === 'boolean' ? proposal.args.notifyOnlyOnChange : undefined,
        },
        `proposal-routine:${proposal.proposalId}`
      );
      result = {
        summary: applied.summary,
        routineId: applied.routineId,
      };
    } else if (proposal.tool === 'remember') {
      if (!this.memory) throw new AppError('记忆服务不可用', 500);
      const content = typeof proposal.args.content === 'string' ? proposal.args.content : '';
      const saved = this.memory.add(proposal.botId, {
        content, requestId: `proposal-remember:${proposal.proposalId}`, sourceTaskId: proposal.taskId,
      });
      result = { summary: `已记住：${saved.content}` };
    } else if (proposal.tool === 'delegate_to_bot') {
      if (!this.tasks || !this.bots) throw new AppError('交接服务不可用', 500);
      const botId = proposal.args.botId as string;
      const objective =
        typeof proposal.args.objective === 'string'
          ? proposal.args.objective
          : '';
      const targetBot = this.bots.get(botId);
      const child = this.tasks.send(
        botId,
        objective,
        `proposal-delegate:${proposal.proposalId}`
      );
      result = {
        summary: `已交给「${targetBot.name}」`,
        taskId: child.taskId,
        botId: targetBot.botId,
      };
    }

    const now = new Date().toISOString();
    const updated: ActionProposal = {
      ...proposal,
      status: 'confirmed',
      result,
      updatedAt: now,
    };
    this.store.put('action-proposal', proposal.proposalId, updated);
    return updated;
  }

  dismiss(proposalId: string): ActionProposal {
    const proposal = this.get(proposalId);
    if (proposal.status !== 'pending') {
      if (proposal.status === 'dismissed') return proposal;
      throw new AppError(`提议已处于 ${proposal.status} 状态，无法取消`, 409);
    }
    const now = new Date().toISOString();
    const updated: ActionProposal = {
      ...proposal,
      status: 'dismissed',
      updatedAt: now,
    };
    this.store.put('action-proposal', proposal.proposalId, updated);
    return updated;
  }

  /** A model-proposed memory: guarded here so the tool cannot write memory or flood the chat with cards. */
  proposeMemory(taskId: string, input: { content: string; instruction: string }): MemoryProposalResult {
    const task = this.store.get<TaskRecord>('task', taskId);
    if (!task) throw new AppError('任务不存在', 404);
    if (!this.memory) throw new AppError('记忆服务不可用', 500);
    if (task.status === 'cancelled' || task.messageRecalledAt) return { rejected: true, reason: TASK_STOPPED };
    const content = input.content.trim();
    if (!content || content.length > MEMORY_MAX_CHARACTERS) {
      return { rejected: true, reason: `记忆内容需在 1–${MEMORY_MAX_CHARACTERS} 字之间` };
    }
    if (!instructionBound(task.prompt, input.instruction)) {
      return { rejected: true, reason: '动作指令必须摘自本轮用户消息' };
    }
    const own = this.listForTask(taskId).filter(p => p.tool === 'remember');
    // A replayed tool call carries the same arguments, so it must find its own card rather than count as a second one.
    const replayed = own.find(p => p.args.content === content);
    if (replayed) {
      if (replayed.status !== 'pending') return { rejected: true, reason: '用户已处理这张记忆提议卡，不要再次提议' };
      return { proposed: true, proposalId: replayed.proposalId, summary: replayed.summary };
    }
    if (own.length > 0) {
      return { rejected: true, reason: `本轮已有记忆提议（${own[0].summary}）正在等用户确认，不要再次提议` };
    }
    // Quoting any two characters of the message is not enough: the card must carry the user's own words,
    // otherwise text injected through a fetched page could pass with a harmless quote such as "天气".
    if (!repeatsQuote(content, input.instruction)) {
      return { rejected: true, reason: '记忆内容必须包含用户的原话' };
    }

    const saved = this.memory.list(task.botId);
    const pending = this.store
      .listWhere<ActionProposal>('action-proposal', { botId: task.botId, status: ['pending'] })
      .filter(p => p.tool === 'remember');
    const known = [...saved.map(m => m.content), ...pending.map(p => p.args.content)];
    if (known.some(value => typeof value === 'string' && value.trim() === content)) {
      return { rejected: true, reason: '这条内容已经记住或正在等你确认' };
    }
    if (saved.length >= MEMORY_MAX_ENTRIES) return { rejected: true, reason: MEMORY_FULL_MESSAGE };

    const proposal = this.create({
      runId: task.runId,
      taskId,
      botId: task.botId,
      tool: 'remember',
      args: { content },
      instruction: input.instruction,
      summary: `记住：${content}`,
    });
    return { proposed: true, proposalId: proposal.proposalId, summary: proposal.summary };
  }

  create(input: {
    runId: string;
    taskId: string;
    botId: string;
    tool: ActionProposal['tool'];
    args: Record<string, unknown>;
    instruction: string;
    summary: string;
  }): ActionProposal {
    // A tool call racing a cancel or recall must not leave a new card built from that request.
    const task = this.store.get<TaskRecord>('task', input.taskId);
    if (task && (task.status === 'cancelled' || task.messageRecalledAt)) throw new AppError(TASK_STOPPED, 409);
    const hash = createHash('sha256')
      .update(`${input.runId}:${input.tool}:${JSON.stringify(input.args)}`)
      .digest('hex')
      .slice(0, 24);
    const proposalId = `proposal_${hash}`;

    const existing = this.store.get<ActionProposal>(
      'action-proposal',
      proposalId
    );
    if (existing) {
      return existing;
    }

    const now = new Date().toISOString();
    const proposal: ActionProposal = {
      proposalId,
      runId: input.runId,
      taskId: input.taskId,
      botId: input.botId,
      tool: input.tool,
      args: input.args,
      instruction: input.instruction,
      summary: input.summary,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };

    this.store.transaction(() => {
      this.store.put('action-proposal', proposal.proposalId, proposal);
      const task = this.store.get<TaskRecord>('task', input.taskId);
      if (task) {
        const proposalIds = task.proposalIds ?? [];
        if (!proposalIds.includes(proposalId)) {
          this.store.put('task', task.taskId, {
            ...task,
            proposalIds: [...proposalIds, proposalId],
          });
        }
      }
    });

    return proposal;
  }
}
