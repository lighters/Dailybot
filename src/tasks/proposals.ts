import { createHash } from 'node:crypto';
import {
  AppError,
  type ActionProposal,
  type BotDefinition,
  type TaskRecord,
} from '../contracts/domain.js';
import { ProductStore } from '../storage/product-store.js';
import type { RoutineSchedule } from '../routines/schedule.js';
import { describeSchedule } from '../routines/schedule.js';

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
      return scheduleDesc
        ? `创建计划「${name || '未命名计划'}」· ${scheduleDesc}`
        : `创建计划「${name || '未命名计划'}」`;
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

  return '待确认操作';
}

export class ProposalService {
  constructor(private store: ProductStore) {}

  get(proposalId: string): ActionProposal {
    const proposal = this.store.get<ActionProposal>(
      'action-proposal',
      proposalId
    );
    if (!proposal) throw new AppError('提议不存在', 404);
    return proposal;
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
