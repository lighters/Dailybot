import { createHash } from 'node:crypto';
import {
  AppError,
  BOT_PURPOSE_MAX,
  HANDOFF_OBJECTIVE_MAX,
  PROFILE_REASON_MAX,
  settledCardMessage,
  MESSAGE_MAX,
  text,
  type ActionProposal,
  type BotDefinition,
  type TaskRecord,
} from '../contracts/domain.js';
import { ModelAdmissionError } from '../contracts/model-availability.js';
import { ProductStore } from '../storage/product-store.js';
import type { RoutineSchedule } from '../routines/schedule.js';
import { describeSchedule } from '../routines/schedule.js';
import { describeMailTriggerCard } from '../routines/mail-trigger.js';
import type { BotService } from '../bots/service.js';
import type { LibraryNote, WorkspaceService, RoutineArguments } from '../bots/workspace.js';
import type { TaskService } from './service.js';
import type { MemoryService } from '../bots/memory.js';
import type { LibraryService } from '../bots/library.js';
import type { SkillInput, SkillService } from '../skills/service.js';
import type { GoalService } from '../goals/service.js';
import { GOAL_FIELD_MAX, GOAL_TITLE_MAX } from '../contracts/goals.js';
import { SKILL_BODY_MAX, SKILL_NAME_MAX, SKILL_WHEN_MAX } from '../contracts/skills.js';
import { blockedByGuard, instructionBound, ONGOING_GOAL_WORDS, repeatsQuote } from '../bots/action-guard.js';
import { WAITING_FOR_ANSWER } from '../contracts/questions.js';
import { listTaskSteps } from './steps.js';
import { LIBRARY_FULL_MESSAGE, LIBRARY_NOTE_CHARACTERS, LIBRARY_TITLE_CHARACTERS } from '../contracts/library-context.js';
import type { LibraryRevisionRecord } from '../contracts/domain.js';
import { GROUP_BUSY, GROUP_KIND, type GroupChat } from '../contracts/group-chat.js';
import {
  MEMORY_FULL_MESSAGE, MEMORY_MAX_CHARACTERS, MEMORY_MAX_ENTRIES, SHARED_MEMORY_FULL_MESSAGE, currentMemory, currentRequestOnly,
} from '../contracts/memory.js';

const LIBRARY_CHANGED = '资料已被修改，草稿没有覆盖；请让助手按最新版本重写';
const LIBRARY_DELETED = '资料已删除，草稿没有保存';
const LIBRARY_DOCUMENT_KEPT = '上传的文档不能用草稿改写正文，可以另存为一份新资料';
const LIBRARY_DRAFT_HANDLED = '用户已处理这张资料草稿卡，不要再次提议';
const SKILL_DRAFT_HANDLED = '用户已处理这张技能草稿卡，不要再次提议';
const PROFILE_CHANGED = '职责已被修改，没有覆盖；请让助手按最新职责重写';
const PROFILE_HANDLED = '用户已处理这张职责修改提议，不要再次提议';
const PROFILE_RETIRED = '这张职责修改提议已被更新的一张取代，不要再次提议';
const PROFILE_MOVED = '本轮开始后职责已被修改，没有生成卡片；请按最新职责重新提议';
const PROFILE_NOT_LASTING = '用户没有说以后都这样做，不能修改职责；只按这次的要求做即可';
const GOAL_NOT_LASTING = '用户没有要求持续推进，不能创建目标；这次的事直接做即可';
const GOAL_HANDLED = '用户已处理这张目标提议，不要再次提议';
const GOAL_AFTER_READING = '本轮已经读取过网页、资料或其他内容，目标请在单独一条消息里提出';
interface GoalDraft { instruction: string; title: string; doneWhen: string; deliverable: string; nextStep: string }
const PROFILE_AFTER_READING = '本轮已经读取过网页、资料或其他内容，职责修改请在单独一条消息里提出';
// A role is in every later prompt, so only the user's own words asking for a lasting change may start a card.
const LASTING_WORDS = /以后|今后|往后|此后|每次|每回|一直|总是|始终|默认|下次|从现在起|从今天起/u;
interface LibraryDraftInput { instruction: string; title: string; content: string; noteId?: string }
// An answer turn repeats the original request as its prompt; the words the user typed this turn are the answers,
// so an instruction that is one whole answer is quoted from this turn. Part of an answer is not.
function quotesAnswer(task: TaskRecord, instruction: string): boolean {
  return (task.userAnswers?.items ?? []).some(
    item => instructionBound(item.answer, instruction) && instructionBound(instruction, item.answer)
  );
}
const lineCount = (value: string) => value.split('\n').length;
// An update replaces the whole text, so the card says so with line counts: lines a draft drops are not otherwise visible.
const libraryDraftSummary = (title: string, update?: { nextRevision: number; baseLines: number; lines: number }) =>
  update
    ? `更新资料《${title}》为第 ${update.nextRevision} 版（替换全文：原 ${update.baseLines} 行 → ${update.lines} 行）`
    : `存为资料《${title}》`;

export type MemoryProposalResult =
  | { proposed: true; proposalId: string; summary: string }
  | { rejected: true; reason: string };

export function proposalSummary(
  tool: ActionProposal['tool'],
  args: Record<string, unknown>,
  bots: BotDefinition[],
  /** The plans the task read, so a card names the plan rather than its id. */
  routines: readonly { id: string; name: string; trigger?: unknown }[] = []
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
          ? routines.find(routine => routine.id === args.routineId)?.name ?? args.routineId.trim()
          : '未命名计划';

    const mail = proposedMailTrigger(args.trigger);
    if (action === 'create') {
      const scheduleDesc = mail
        ? describeMailTriggerCard(mail)
        : args.schedule
          ? describeSchedule(args.schedule as RoutineSchedule)
          : '';
      const until = (typeof args.until === 'string' && args.until ? ` · 截止 ${args.until}` : '') +
        (args.notifyOnlyOnChange === true ? ' · 有变化才提醒' : '') +
        (typeof args.skillName === 'string' && args.skillName.trim() ? ` · 按技能《${args.skillName.trim()}》` : '');
      return scheduleDesc
        ? `创建计划「${name || '未命名计划'}」· ${scheduleDesc}${until}`
        : `创建计划「${name || '未命名计划'}」${until}`;
    }
    if (action === 'pause') return `暂停计划「${name}」`;
    if (action === 'resume') return `恢复计划「${name}」`;
    if (action === 'delete') return `删除计划「${name}」`;
    if (action === 'update') {
      const skill = typeof args.skillName !== 'string' ? '' : args.skillName.trim() ? ` · 按技能《${args.skillName.trim()}》` : ' · 不再按技能';
      const leavesMail = !mail && args.schedule !== undefined && routines.find(routine => routine.id === args.routineId)?.trigger;
      const when = mail
        ? ` · 改为${describeMailTriggerCard(mail)}`
        : leavesMail ? ` · 改为按时间运行（不再等邮件）：${describeSchedule(args.schedule as RoutineSchedule)}` : '';
      return `修改计划「${name}」${when}${skill}`;
    }
    if (action === 'list') return '查看例行任务';
    return `管理计划「${name}」`;
  }

  if (tool === 'delegate_to_bot') {
    const parts = proposedDelegations(args).map(({ botId, objective }) => {
      const name = bots.find(b => b.botId === botId)?.name ?? '专业 Bot';
      return `交给「${name}」：${objective.slice(0, 60)}`;
    });
    return parts.join('；') || '交给专业 Bot';
  }

  if (tool === 'remember') return `记住：${typeof args.content === 'string' ? args.content : ''}`;
  if (tool === 'create_skill') return `新建技能《${typeof args.name === 'string' ? args.name : ''}》`;
  if (tool === 'library_write' && typeof args.title === 'string' && typeof args.content === 'string') {
    const update = typeof args.baseRevision === 'number' && typeof args.baseLines === 'number'
      ? { nextRevision: args.baseRevision + 1, baseLines: args.baseLines, lines: lineCount(args.content) }
      : undefined;
    return libraryDraftSummary(args.title, update);
  }
  return '待确认操作';
}

/** The folder and filters a card shows, as the model gave them; the workspace validates them on confirm. */
function proposedMailTrigger(value: unknown): RoutineArguments['trigger'] {
  if (!value || typeof value !== 'object') return undefined;
  const { mailbox, to, from, subject } = value as Record<string, unknown>;
  const optional = (field: unknown) => (typeof field === 'string' && field.trim() ? field.trim() : undefined);
  const folder = optional(mailbox);
  return folder ? { mailbox: folder, to: optional(to), from: optional(from), subject: optional(subject) } : undefined;
}

/** A card's stored trigger, narrowed as the card showed it; one that cannot be read fails the card, not the plan. */
function confirmedMailTrigger(value: unknown): RoutineArguments['trigger'] {
  if (value === undefined) return undefined;
  const trigger = proposedMailTrigger(value);
  if (!trigger) throw new AppError('邮件触发设置无效');
  return trigger;
}

/** Cards made before G10 B1 hold one botId/objective; newer ones hold the delegations list. */
function proposedDelegations(args: Record<string, unknown>): { botId: string; objective: string }[] {
  const list = Array.isArray(args.delegations) ? args.delegations : [args];
  return list.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const { botId, objective } = item as Record<string, unknown>;
    return typeof botId === 'string' ? [{ botId, objective: typeof objective === 'string' ? objective : '' }] : [];
  });
}

const TASK_STOPPED = '任务已停止或请求已撤回，不能再提出操作';
const FROM_CARD = '这条消息由确认卡转来，不是用户的原话，不能生成草稿卡';
// A group frees up when its current message ends, so a hand-off card confirmed meanwhile waits too.
const USER_CAN_FREE: ReadonlySet<string> = new Set([MEMORY_FULL_MESSAGE, SHARED_MEMORY_FULL_MESSAGE, LIBRARY_FULL_MESSAGE, GROUP_BUSY]);

/** Posts a confirmed hand-off back into the group it was proposed in, as a message that @-mentions the members. */
type GroupSender = (
  groupId: string, input: { content: string; mentions: string[]; clientRequestId: string; cardId: string; materialsOf: TaskRecord },
) => TaskRecord;
const CARD_TOO_LONG = '交给这些助手的内容合起来太长，发不进群里，请分开交办';
const MEMBER_LEFT = '有助手已不在群里，请重新交办';

export class ProposalService {
  private sendToGroup?: GroupSender;
  setGroupSender(sender: GroupSender) { this.sendToGroup = sender; }

  constructor(
    private store: ProductStore,
    private bots?: BotService,
    private workspace?: WorkspaceService,
    private tasks?: TaskService,
    private memory?: MemoryService,
    private library?: LibraryService,
    private skills?: SkillService,
    private goals?: GoalService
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
      throw new AppError(settledCardMessage(proposal.status, '确认'), 409);
    }
    try {
      return this.apply(proposal);
    } catch (err) {
      // A card that can never apply (gone, conflicting, invalid) says why instead of staying pending; one whose
      // assistant is archived can apply again once it is restored, so it waits.
      const owner = this.bots?.list().find(bot => bot.botId === proposal.botId);
      const waitsForRestore = owner !== undefined && owner.status !== 'active';
      // A full memory or Library frees up when the user deletes something; the card waits for that too.
      const waitsForSpace = err instanceof AppError && USER_CAN_FREE.has(err.message);
      const waitsForModel = err instanceof ModelAdmissionError;
      if (
        !(err instanceof AppError)
        || ![400, 404, 409].includes(err.statusCode)
        || waitsForRestore
        || waitsForSpace
        || waitsForModel
      ) {
        throw err;
      }
      return this.fail(proposal, err.message);
    }
  }

  private apply(proposal: ActionProposal): ActionProposal {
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
      let expectedRevision = typeof proposal.args.expectedRevision === 'number' ? proposal.args.expectedRevision : undefined;
      if (action === 'pause' || action === 'resume') {
        // A confirmation may stay open across edits. Use the version this task saw even if the tool omitted it.
        const task = this.store.get<TaskRecord>('task', proposal.taskId);
        const seen = task?.routineContext?.find(plan => plan.id === proposal.args.routineId);
        if (seen && expectedRevision !== undefined && expectedRevision !== seen.revision) {
          throw new AppError('计划已更新，请重新查看后再操作。', 409);
        }
        expectedRevision ??= seen?.revision;
        if (expectedRevision === undefined) throw new AppError('无法确认当时的计划版本，请重新查看后再操作。', 409);
      }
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
          expectedRevision,
          schedule: proposal.args.schedule as RoutineArguments['schedule'],
          until: typeof proposal.args.until === 'string' ? proposal.args.until : undefined,
          notifyOnlyOnChange: typeof proposal.args.notifyOnlyOnChange === 'boolean' ? proposal.args.notifyOnlyOnChange : undefined,
          skillName: typeof proposal.args.skillName === 'string' ? proposal.args.skillName : undefined,
          trigger: confirmedMailTrigger(proposal.args.trigger),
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
      const requestId = `proposal-remember:${proposal.proposalId}`;
      if (proposal.args.scope === 'shared') {
        result = { summary: `所有助手都会记住：${this.memory.addShared({ content, requestId }).content}` };
      } else {
        const saved = this.memory.add(proposal.botId, { content, requestId, sourceTaskId: proposal.taskId });
        result = { summary: `已记住：${saved.content}` };
      }
    } else if (proposal.tool === 'create_skill') {
      if (!this.skills) throw new AppError('技能服务不可用', 500);
      const { name, whenToUse, body } = proposal.args;
      if (typeof name !== 'string' || typeof whenToUse !== 'string' || typeof body !== 'string') {
        throw new AppError('技能草稿内容无效', 500);
      }
      try {
        const created = this.skills.create({ name, whenToUse, body, requestId: `proposal-skill:${proposal.proposalId}` });
        result = { summary: `已新建技能《${created.name}》，可在助手详情里启用` };
      } catch (err) {
        // A name taken or a full library meanwhile: retrying cannot succeed, so the card says why instead of staying pending.
        if (err instanceof AppError && err.statusCode === 409) return this.fail(proposal, `${err.message}，草稿没有保存`);
        throw err;
      }
    } else if (proposal.tool === 'library_write') {
      if (!this.library || !this.workspace || !this.bots) throw new AppError('资料服务不可用', 500);
      const { title, content, noteId, baseRevision } = proposal.args;
      if (typeof title !== 'string' || typeof content !== 'string') throw new AppError('资料草稿内容无效', 500);
      if (this.bots.get(proposal.botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      if (typeof noteId === 'string') {
        const current = this.store.get<LibraryNote>('bot-library', noteId);
        if (!current || current.botId !== proposal.botId) return this.fail(proposal, LIBRARY_DELETED);
        const revision = current.revision ?? 1;
        // The note is written before the card is marked confirmed; after a crash in between, the retry finds its own
        // write rather than a conflict.
        const applied = revision === Number(baseRevision) + 1 && current.title === title && current.content === content;
        // Otherwise the draft was written against the version the task saw; a newer version is the user's and is kept.
        if (!applied && revision !== baseRevision) return this.fail(proposal, LIBRARY_CHANGED);
        const updated = applied ? { title, revision } : this.library.update(proposal.botId, noteId, revision, { title, content });
        result = { summary: `已更新资料《${updated.title}》为第 ${updated.revision} 版` };
      } else {
        const created = this.workspace.addLibrary(proposal.botId, {
          title, content, requestId: `proposal-library:${proposal.proposalId}`,
        });
        result = { summary: `已存为资料《${created.title}》` };
      }
    } else if (proposal.tool === 'update_profile') {
      if (!this.bots) throw new AppError('Bot 服务不可用', 500);
      const { purpose, basePurpose } = proposal.args;
      if (typeof purpose !== 'string' || typeof basePurpose !== 'string') throw new AppError('职责修改内容无效', 500);
      const { bots } = this;
      return this.store.transaction(() => {
        const current = bots.get(proposal.botId);
        // A role other than the one the card was made against is the user's newer edit and is kept.
        if (current.purpose !== basePurpose) return this.fail(proposal, PROFILE_CHANGED);
        const updated = bots.updateInTransaction(proposal.botId, current.profileVersion, { purpose });
        return this.settle(proposal, { summary: `已更新职责（第 ${updated.profileVersion} 版）` });
      });
    } else if (proposal.tool === 'create_goal') {
      if (!this.goals) throw new AppError('目标服务不可用', 500);
      const { title, doneWhen, deliverable, nextStep } = proposal.args;
      if (typeof title !== 'string' || typeof doneWhen !== 'string' || typeof deliverable !== 'string' || typeof nextStep !== 'string') {
        throw new AppError('目标提议内容无效', 500);
      }
      const goal = this.goals.create(
        { botId: proposal.botId, title, doneWhen, deliverable, nextStep, sourceTaskId: proposal.taskId },
        `proposal-goal:${proposal.proposalId}`,
      );
      result = { summary: `已创建目标「${goal.title}」` };
    } else if (proposal.tool === 'delegate_to_bot') {
      const { tasks, bots } = this;
      if (!tasks || !bots) throw new AppError('交接服务不可用', 500);
      const targets = proposedDelegations(proposal.args);
      // Checked before sending any: a card that can never be sent in full fails instead of half-sending.
      const active = new Set(bots.list().filter(bot => bot.status === 'active').map(bot => bot.botId));
      const unavailable = targets.find(({ botId }) => !active.has(botId));
      if (unavailable) return this.fail(proposal, '有助手已归档或不存在，请重新发起交办');
      // Every message is checked before the first is sent, so a card never fails after sending part of it.
      for (const { objective } of targets) text(objective, '消息', HANDOFF_OBJECTIVE_MAX);
      const source = this.store.get<TaskRecord>('task', proposal.taskId);
      if (source?.origin === 'group' && source.groupId) {
        if (!this.sendToGroup) throw new AppError('群聊服务不可用', 500);
        const content = targets.map(({ objective }) => objective).join('；');
        if (content.length > MESSAGE_MAX) return this.fail(proposal, CARD_TOO_LONG);
        // A member removed since the card was made can never be asked through it.
        const members = this.store.get<GroupChat>(GROUP_KIND, source.groupId)?.memberBotIds ?? [];
        if (targets.some(({ botId }) => !members.includes(botId))) return this.fail(proposal, MEMBER_LEFT);
        // Confirming is the user's @: one group message naming the members, through the same admission and handoff,
        // marked as the confirmed card so it never reads as words the user typed.
        const task = this.sendToGroup(source.groupId, {
          content,
          mentions: targets.map(({ botId }) => botId),
          clientRequestId: `proposal-delegate:${proposal.proposalId}`,
          cardId: proposal.proposalId,
          // The files of the message that made the card were used up by it; the confirmed message reads the same ones.
          materialsOf: source,
        });
        const names = targets.map(({ botId }) => `「${bots.get(botId).name}」`).join('、');
        return this.settle(proposal, { summary: `已在群里交给${names}`, taskId: task.taskId });
      }
      // Confirmed handoffs are ordinary messages to each assistant: they run side by side, not one after another.
      const sent = targets.map(({ botId, objective }, index) => {
        const targetBot = bots.get(botId);
        // The first keeps the key cards made before G10 B1 used, so confirming one of those again is a replay.
        const key = index === 0 ? `proposal-delegate:${proposal.proposalId}` : `proposal-delegate:${proposal.proposalId}:${index}`;
        // The files the user gave with the request go with the work; the host's own notes stay with the host.
        const options = source ? { filesOf: source, fromCard: true as const } : { fromCard: true as const };
        return { bot: targetBot, task: tasks.send(botId, objective, key, options) };
      });
      result = {
        summary: `已交给${sent.map(({ bot }) => `「${bot.name}」`).join('、')}`,
        taskId: sent[0]?.task.taskId,
        botId: sent[0]?.bot.botId,
      };
    }

    return this.settle(proposal, result);
  }

  private settle(proposal: ActionProposal, result: ActionProposal['result']): ActionProposal {
    const updated: ActionProposal = { ...proposal, status: 'confirmed', result, updatedAt: new Date().toISOString() };
    this.store.put('action-proposal', proposal.proposalId, updated);
    return updated;
  }

  private fail(proposal: ActionProposal, error: string): ActionProposal {
    const failed: ActionProposal = { ...proposal, status: 'failed', error, updatedAt: new Date().toISOString() };
    this.store.put('action-proposal', proposal.proposalId, failed);
    return failed;
  }

  /** Checks shared by drafts the user confirms: a live task, no pending question, and the user's own words. */
  private draftTask(taskId: string, instruction: string): TaskRecord | { rejected: true; reason: string } {
    const task = this.store.get<TaskRecord>('task', taskId);
    if (!task) throw new AppError('任务不存在', 404);
    if (task.status === 'cancelled' || task.messageRecalledAt) return { rejected: true, reason: TASK_STOPPED };
    if (task.fromCard) return { rejected: true, reason: FROM_CARD };
    // The answer re-runs this request, which would make the draft a second time.
    if (task.questionId) return { rejected: true, reason: WAITING_FOR_ANSWER };
    if (!instructionBound(task.prompt, instruction)) return { rejected: true, reason: '动作指令必须摘自本轮用户消息' };
    return task;
  }

  /** A model-proposed skill (R2-05): only a card until the user confirms, and confirming does not enable it anywhere. */
  proposeSkill(taskId: string, input: SkillInput & { instruction: string }): MemoryProposalResult {
    const task = this.draftTask(taskId, input.instruction);
    if ('rejected' in task) return task;
    // The same one-line form the skill library saves, so the card names what will be saved.
    const oneLine = (value: string) => value.replace(/\s+/gu, ' ').trim();
    const args = { name: oneLine(input.name), whenToUse: oneLine(input.whenToUse), body: input.body };
    if (!args.name || args.name.length > SKILL_NAME_MAX || !args.whenToUse || args.whenToUse.length > SKILL_WHEN_MAX
      || !args.body.trim() || args.body.length > SKILL_BODY_MAX) {
      return { rejected: true, reason: `技能名称 1–${SKILL_NAME_MAX} 字、适用场景 1–${SKILL_WHEN_MAX} 字、做法 1–${SKILL_BODY_MAX} 字` };
    }
    const own = this.listForTask(taskId).filter(p => p.tool === 'create_skill');
    const replayed = own.find(p => JSON.stringify(p.args) === JSON.stringify(args));
    if (replayed) {
      if (replayed.status !== 'pending') return { rejected: true, reason: SKILL_DRAFT_HANDLED };
      return { proposed: true, proposalId: replayed.proposalId, summary: replayed.summary };
    }
    if (own.length > 0) return { rejected: true, reason: `本轮已有技能草稿（${own[0].summary}）正在等用户确认，不要再次提议` };
    const proposal = this.create({
      runId: task.runId, taskId, botId: task.botId, tool: 'create_skill', args, instruction: input.instruction,
      summary: proposalSummary('create_skill', args, []),
    });
    return { proposed: true, proposalId: proposal.proposalId, summary: proposal.summary };
  }

  /**
   * A model-written Library draft (R2-09): only a card until the user confirms. An update names a note from the
   * task's frozen snapshot, and the snapshot's revision, not the model, fixes the version it is based on.
   */
  proposeLibraryWrite(taskId: string, input: LibraryDraftInput): MemoryProposalResult {
    const task = this.draftTask(taskId, input.instruction);
    if ('rejected' in task) return task;
    const title = input.title.trim();
    const content = input.content;
    if (!title || title.length > LIBRARY_TITLE_CHARACTERS || !content.trim() || content.length > LIBRARY_NOTE_CHARACTERS) {
      return { rejected: true, reason: `资料名称需在 1–${LIBRARY_TITLE_CHARACTERS} 字、内容需在 1–${LIBRARY_NOTE_CHARACTERS} 字之间` };
    }
    const base = input.noteId ? task.librarySnapshot?.find(item => item.noteId === input.noteId) : undefined;
    if (input.noteId && !base) return { rejected: true, reason: '只能更新本轮资料快照里的资料' };
    // An uploaded PDF or Word note keeps the text taken from its file, so a draft cannot replace it.
    if (base && this.store.get<LibraryNote>('bot-library', base.noteId)?.document) {
      return { rejected: true, reason: LIBRARY_DOCUMENT_KEPT };
    }
    const baseText = base && this.store.get<LibraryRevisionRecord>('bot-library-rev', `${base.noteId}:${base.revision}`)?.content;
    const args = {
      title, content,
      ...(base ? { noteId: base.noteId, baseRevision: base.revision, baseLines: lineCount(baseText ?? '') } : {}),
    };
    const own = this.listForTask(taskId).filter(p => p.tool === 'library_write');
    // A replayed tool call carries the same arguments, so it finds its own card rather than counting as a second one.
    const replayed = own.find(p => JSON.stringify(p.args) === JSON.stringify(args));
    if (replayed) {
      if (replayed.status !== 'pending') return { rejected: true, reason: LIBRARY_DRAFT_HANDLED };
      return { proposed: true, proposalId: replayed.proposalId, summary: replayed.summary };
    }
    if (own.length > 0) return { rejected: true, reason: `本轮已有资料草稿（${own[0].summary}）正在等用户确认，不要再次提议` };
    const proposal = this.create({
      runId: task.runId, taskId, botId: task.botId, tool: 'library_write', args, instruction: input.instruction,
      summary: proposalSummary('library_write', args, []),
    });
    return { proposed: true, proposalId: proposal.proposalId, summary: proposal.summary };
  }

  /**
   * A model-proposed role (R4-06): only a card until the user confirms. Its base is the role the task was given, so a
   * role the user edits meanwhile is never overwritten. An assistant has one role card waiting, the newest.
   */
  proposeProfileChange(taskId: string, input: { instruction: string; purpose: string; reason: string }): MemoryProposalResult {
    const task = this.draftTask(taskId, input.instruction);
    if ('rejected' in task) return task;
    const purpose = input.purpose.trim();
    const reason = input.reason.replace(/\s+/gu, ' ').trim();
    if (!purpose || purpose.length > BOT_PURPOSE_MAX || !reason || reason.length > PROFILE_REASON_MAX) {
      return { rejected: true, reason: `职责需在 1–${BOT_PURPOSE_MAX} 字、原因需在 1–${PROFILE_REASON_MAX} 字之间` };
    }
    if (!this.bots) throw new AppError('Bot 服务不可用', 500);
    const basePurpose = task.botSnapshot.purpose;
    if (purpose === basePurpose) return { rejected: true, reason: '新职责与现在的职责相同' };
    const args = { purpose, basePurpose, reason };
    const own = this.listForTask(taskId).filter(p => p.tool === 'update_profile');
    const replayed = own.find(p => JSON.stringify(p.args) === JSON.stringify(args));
    if (replayed) {
      if (replayed.status === 'expired') return { rejected: true, reason: PROFILE_RETIRED };
      if (replayed.status !== 'pending') return { rejected: true, reason: PROFILE_HANDLED };
      return { proposed: true, proposalId: replayed.proposalId, summary: replayed.summary };
    }
    if (own.length > 0) return { rejected: true, reason: `本轮已经提过职责修改（${own[0].summary}），不要再次提议` };
    if (!LASTING_WORDS.test(input.instruction)) return { rejected: true, reason: PROFILE_NOT_LASTING };
    // Text a tool brought in this turn (a page, a note, a connector's data) must not become a lasting instruction.
    if (listTaskSteps(this.store, taskId).some(step => step.toolName !== 'propose_profile_change')) {
      return { rejected: true, reason: PROFILE_AFTER_READING };
    }
    // A card made against a role the user has since changed could only fail, and would retire a card that can apply.
    if (this.bots.get(task.botId).purpose !== basePurpose) return { rejected: true, reason: PROFILE_MOVED };
    const older = this.store
      .listWhere<ActionProposal>('action-proposal', { botId: task.botId, status: ['pending'] })
      .filter(p => p.tool === 'update_profile');
    const proposal = this.create({
      runId: task.runId, taskId, botId: task.botId, tool: 'update_profile', args, instruction: input.instruction,
      summary: `修改「${task.botSnapshot.name}」的职责`, retires: older.map(p => p.proposalId),
    });
    return { proposed: true, proposalId: proposal.proposalId, summary: proposal.summary };
  }

  /** A model-proposed goal (R7-01): only a card until the user confirms, and only when the user asked for something ongoing. */
  proposeGoal(taskId: string, input: GoalDraft): MemoryProposalResult {
    const task = this.draftTask(taskId, input.instruction);
    if ('rejected' in task) return task;
    const guardReason = blockedByGuard('create_goal', task.prompt);
    if (guardReason) return { rejected: true, reason: guardReason };
    const line = (value: string) => value.replace(/\s+/gu, ' ').trim();
    const args = {
      title: line(input.title), doneWhen: line(input.doneWhen), deliverable: line(input.deliverable), nextStep: line(input.nextStep),
    };
    if (!args.title || args.title.length > GOAL_TITLE_MAX
      || [args.doneWhen, args.deliverable, args.nextStep].some(value => !value || value.length > GOAL_FIELD_MAX)) {
      return { rejected: true, reason: `目标 1–${GOAL_TITLE_MAX} 字，完成条件、每次交付、下一步各 1–${GOAL_FIELD_MAX} 字` };
    }
    const own = this.listForTask(taskId).filter(p => p.tool === 'create_goal');
    const replayed = own.find(p => JSON.stringify(p.args) === JSON.stringify(args));
    if (replayed) {
      if (replayed.status !== 'pending') return { rejected: true, reason: GOAL_HANDLED };
      return { proposed: true, proposalId: replayed.proposalId, summary: replayed.summary };
    }
    if (own.length > 0) return { rejected: true, reason: `本轮已经提过目标（${own[0].summary}），不要再次提议` };
    if (!ONGOING_GOAL_WORDS.test(task.prompt) || !ONGOING_GOAL_WORDS.test(input.instruction)) {
      return { rejected: true, reason: GOAL_NOT_LASTING };
    }
    // Its words go into every later prompt of this assistant, like a role, so nothing read this turn may write them.
    if (listTaskSteps(this.store, taskId).some(step => step.toolName !== 'propose_goal')) {
      return { rejected: true, reason: GOAL_AFTER_READING };
    }
    const proposal = this.create({
      runId: task.runId, taskId, botId: task.botId, tool: 'create_goal', args, instruction: input.instruction,
      summary: `新目标：${args.title}`,
    });
    return { proposed: true, proposalId: proposal.proposalId, summary: proposal.summary };
  }

  dismiss(proposalId: string): ActionProposal {
    const proposal = this.get(proposalId);
    if (proposal.status !== 'pending') {
      if (proposal.status === 'dismissed') return proposal;
      throw new AppError(settledCardMessage(proposal.status, '取消'), 409);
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
    if (task.fromCard) return { rejected: true, reason: FROM_CARD };
    const content = input.content.trim();
    if (task.steerFrom || currentRequestOnly(task.prompt) || currentRequestOnly(input.instruction)) {
      return { rejected: true, reason: '临时要求只用于本次。如需多次使用，请在记忆中选择短期安排和截止日。' };
    }
    if (!content || content.length > MEMORY_MAX_CHARACTERS) {
      return { rejected: true, reason: `记忆内容需在 1–${MEMORY_MAX_CHARACTERS} 字之间` };
    }
    if (!instructionBound(task.prompt, input.instruction) && !quotesAnswer(task, input.instruction)) {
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
    // A fact every assistant already keeps is not proposed again for one of them.
    const active = [...this.memory.listShared(), ...saved].filter(m => currentMemory(m));
    const known = [...active.map(m => m.content), ...pending.map(p => p.args.content)];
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
    /** Pending cards the new one replaces; they expire in the same transaction. */
    retires?: readonly string[];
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
      for (const id of input.retires ?? []) {
        const older = this.store.get<ActionProposal>('action-proposal', id);
        if (older?.status === 'pending') this.store.put('action-proposal', id, { ...older, status: 'expired', updatedAt: now });
      }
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
