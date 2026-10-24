import type { ActionProposal, TaskRecord } from '../contracts/domain.js';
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
      kind: 'question', id: card.questionId, botId: card.botId, taskId: card.taskId, label: '提问', summary: card.title,
      createdAt: card.createdAt,
    }));
  // A group member's command card is shown in no chat yet (the group view lists no commands), so it is not offered
  // here as something to open; it still expires on its own.
  const runs = commands.withStatus(['pending_approval']).filter(run => !groupOf(run.taskId)).map((run): PendingItem => ({
    kind: 'command', id: run.id, botId: run.botId, taskId: run.taskId, label: '本机命令',
    summary: Array.from(run.command).slice(0, COMMAND_SUMMARY_CHARACTERS).join(''), createdAt: run.createdAt,
  }));
  return [...proposals, ...asked, ...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
