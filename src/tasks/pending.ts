import type { ActionProposal, BotDefinition, TaskRecord } from '../contracts/domain.js';
import { GROUP_KIND, type GroupChat } from '../contracts/group-chat.js';
import type { CommandStore } from '../computer/commands.js';
import type { QuestionService } from './questions.js';
import type { ProductStore } from '../storage/product-store.js';
import { QUESTION_KIND, type UserQuestion } from '../contracts/questions.js';

/** One card waiting on the user (R4-07); it is decided on the card itself, this only says where it is. */
export interface PendingItem {
  kind: 'proposal' | 'question' | 'command';
  id: string;
  botId: string;
  taskId: string;
  /** Set when the card is in a group: it opens there, not in the assistant's own chat. */
  groupId?: string;
  label: string;
  summary: string;
  createdAt: string;
}

const PROPOSAL_LABELS: Record<ActionProposal['tool'], string> = {
  create_bot: '创建助手',
  manage_routine: '计划',
  delegate_to_bot: '交办',
  remember: '记忆',
  connector_write: '发送前确认',
  library_write: '资料草稿',
  create_skill: '技能草稿',
  update_profile: '修改职责',
  create_goal: '目标提议',
};
const COMMAND_SUMMARY_CHARACTERS = 80;

/** A read-only projection of the cards' own records, oldest first; nothing here is stored. */
export function pendingItems(store: ProductStore, questions: QuestionService, commands: CommandStore): PendingItem[] {
  const groupOf = (taskId: string) => store.get<TaskRecord>('task', taskId)?.groupId;
  const proposals = store.listWhere<ActionProposal>('action-proposal', { status: ['pending'] }).map((card): PendingItem => {
    const groupId = groupOf(card.taskId);
    return {
      kind: 'proposal', id: card.proposalId, botId: card.botId, taskId: card.taskId, ...(groupId ? { groupId } : {}),
      label: PROPOSAL_LABELS[card.tool], summary: card.summary, createdAt: card.createdAt,
    };
  });
  // A card whose request was stopped or recalled reads as expired (QuestionService.get), so it is not waiting.
  const asked = store.listWhere<UserQuestion>(QUESTION_KIND, { status: ['pending'] })
    .map(card => questions.get(card.questionId))
    .filter(card => card.status === 'pending')
    .map((card): PendingItem => ({
      kind: 'question', id: card.questionId, botId: card.botId, taskId: card.taskId, ...(card.groupId ? { groupId: card.groupId } : {}),
      label: '提问', summary: card.title, createdAt: card.createdAt,
    }));
  // A group's command card, the host's or a member's, is decided in the group (GET /api/groups/:id/chat lists it), under
  // the message that started the host's task; a hand-off's card in the main assistant's chat, under the reply that
  // handed the work over. Either way the row points at that task; a group's row keeps the member who asked.
  const runs = commands.withStatus(['pending_approval']).map((run): PendingItem => {
    const task = store.get<TaskRecord>('task', run.taskId);
    const groupId = task?.groupId;
    const parent = task?.origin === 'delegation' && task.parentTaskId
      ? store.get<TaskRecord>('task', task.parentTaskId)
      : undefined;
    const { botId, taskId } = groupId ? { botId: run.botId, taskId: parent?.taskId ?? run.taskId } : parent ?? run;
    return {
      kind: 'command', id: run.id, botId, taskId, ...(groupId ? { groupId } : {}), label: '本机命令',
      summary: Array.from(run.command).slice(0, COMMAND_SUMMARY_CHARACTERS).join(''), createdAt: run.createdAt,
    };
  });
  // A card is shown while the chat it opens is in the rail: the group for a group card (an archived member's card still
  // waits there), otherwise the assistant's own chat. Archived ones come back when restored.
  const shown = (item: PendingItem) => item.groupId
    ? store.get<GroupChat>(GROUP_KIND, item.groupId)?.status === 'active'
    : store.get<BotDefinition>('bot', item.botId)?.status === 'active';
  return [...proposals, ...asked, ...runs].filter(shown).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
