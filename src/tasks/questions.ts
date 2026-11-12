import { createHash } from 'node:crypto';
import { AppError, taskDelegations, text, type ActionProposal, type TaskRecord } from '../contracts/domain.js';
import {
  QUESTION_ANSWER_MAX,
  QUESTION_ID_MAX,
  QUESTION_KIND,
  QUESTION_MAX_ITEMS,
  QUESTION_MAX_OPTIONS,
  QUESTION_OPTION_MAX,
  QUESTION_PROMPT_MAX,
  QUESTION_TITLE_MAX,
  type AskResult,
  type QuestionItem,
  type UserAnswers,
  type UserQuestion,
} from '../contracts/questions.js';
import type { ProductStore } from '../storage/product-store.js';
import type { SendOptions, TaskService } from './service.js';
import type { GroupChatService } from './group-chat.js';

// Secrets go through the masked settings forms, never through a card whose answer lands in the chat.
const SECRET_REQUEST = /密码|密钥|口令|验证码|令牌|token|api ?key|secret|password/iu;
const SECRET_REJECTED = '提问卡不能用来索要密码、密钥或验证码；需要授权时请让用户到设置里连接';
const ONE_PER_TASK = '本轮已经发过一张提问卡，等用户回答后再继续';
const HANDLED = '用户已处理这张提问卡，不要再次提问';
const TASK_STOPPED = '任务已停止或请求已撤回，不能再提问';
const STALE = '这张提问卡已回答或已失效';
const ALREADY_ACTED = '本轮已经执行或提议了操作，不能再发提问卡；需要的信息请直接在回复里说明';
const STILL_RUNNING = '助手还在处理这条请求，等它回复后再回答';

interface AskInput {
  title: string;
  questions: QuestionItem[];
}

function cleanItems(raw: QuestionItem[]): QuestionItem[] | string {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > QUESTION_MAX_ITEMS) {
    return `一张提问卡需要 1–${QUESTION_MAX_ITEMS} 个问题`;
  }
  const ids = new Set<string>();
  const items: QuestionItem[] = [];
  for (const item of raw) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
    if (!id || id.length > QUESTION_ID_MAX || ids.has(id)) return '每个问题需要不重复的 id';
    if (!prompt || prompt.length > QUESTION_PROMPT_MAX) return `问题需在 1–${QUESTION_PROMPT_MAX} 字之间`;
    ids.add(id);
    if (item.kind === 'text') {
      items.push({ id, prompt, kind: 'text' });
      continue;
    }
    if (item.kind !== 'choice') return '问题类型只能是 choice 或 text';
    const options = [...new Set((item.options ?? []).map(o => (typeof o === 'string' ? o.trim() : '')))];
    const valid = options.every(o => o && o.length <= QUESTION_OPTION_MAX);
    if (!valid || options.length < 2 || options.length > QUESTION_MAX_OPTIONS) {
      return `选择题需要 2–${QUESTION_MAX_OPTIONS} 个不重复的选项，每个不超过 ${QUESTION_OPTION_MAX} 字`;
    }
    items.push({ id, prompt, kind: 'choice', options });
  }
  return items;
}

function displayAnswers(answers: UserAnswers): string {
  // "周会是哪一天？：周三" reads as a typo, so the question's own end mark gives way to the colon.
  const lines = answers.items.map(item => `${item.prompt.replace(/[？?：:]+$/u, '')}：${item.answer}`);
  return [`回答《${answers.title}》`, ...lines].join('\n');
}

const MEMBER_LEFT = '这条消息点名的助手已不在群里，这张卡不能再回答；请重新发一条消息';

/** A legacy pending row cannot revive a stopped or recalled request. Reads never change the stored card. */
export function effectiveQuestion(
  question: UserQuestion,
  task: Pick<TaskRecord, 'status' | 'messageRecalledAt'> | undefined,
): UserQuestion {
  if (question.status !== 'pending' || (task && task.status !== 'cancelled' && !task.messageRecalledAt)) return question;
  return { ...question, status: 'expired' };
}

export class QuestionService {
  private groups?: GroupChatService;
  setGroups(groups: GroupChatService) { this.groups = groups; }

  constructor(
    private store: ProductStore,
    private tasks: TaskService
  ) {}

  private groupSender(): GroupChatService {
    if (!this.groups) throw new AppError('群聊服务不可用', 500);
    return this.groups;
  }

  /** Called by the ask_user tool; a replayed call finds its own card instead of making a second one. */
  ask(taskId: string, input: AskInput): AskResult {
    const task = this.store.get<TaskRecord>('task', taskId);
    if (!task) throw new AppError('任务不存在', 404);
    if (task.status === 'cancelled' || task.messageRecalledAt) return { rejected: true, reason: TASK_STOPPED };
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > QUESTION_TITLE_MAX) {
      return { rejected: true, reason: `标题需在 1–${QUESTION_TITLE_MAX} 字之间` };
    }
    const items = cleanItems(input.questions);
    if (typeof items === 'string') return { rejected: true, reason: items };
    const asked = [title, ...items.flatMap(i => [i.prompt, ...(i.options ?? [])])];
    if (asked.some(value => SECRET_REQUEST.test(value))) return { rejected: true, reason: SECRET_REJECTED };

    const hash = createHash('sha256').update(`${taskId}:${JSON.stringify({ title, items })}`).digest('hex');
    const questionId = `question_${hash.slice(0, 24)}`;
    const own = this.store.listWhere<UserQuestion>(QUESTION_KIND, { botId: task.botId }).filter(q => q.taskId === taskId);
    const replayed = own.find(q => q.questionId === questionId);
    if (replayed) return replayed.status === 'pending' ? { asked: true, questionId } : { rejected: true, reason: HANDLED };
    if (own.length > 0) return { rejected: true, reason: ONE_PER_TASK };
    if (this.acted(task)) return { rejected: true, reason: ALREADY_ACTED };

    const now = new Date().toISOString();
    const question: UserQuestion = {
      questionId,
      taskId,
      botId: task.botId,
      title,
      questions: items,
      status: 'pending',
      revision: 1,
      createdAt: now,
      updatedAt: now,
      ...(task.groupId ? { groupId: task.groupId } : {}),
    };
    // The card and the task's own marker are saved together, so no action tool can slip in between.
    this.store.transaction(() => {
      this.store.put(QUESTION_KIND, questionId, question);
      this.store.put('task', taskId, { ...this.store.get<TaskRecord>('task', taskId), questionId });
    });
    return { asked: true, questionId };
  }

  get(questionId: string): UserQuestion {
    const question = this.store.get<UserQuestion>(QUESTION_KIND, questionId);
    if (!question) throw new AppError('提问卡不存在', 404);
    return this.effective(question);
  }

  /** The assistant's own chat; cards its host runs asked in a group belong to that group. */
  listForBot(botId: string): UserQuestion[] {
    return this.store.listWhere<UserQuestion>(QUESTION_KIND, { botId }).filter(q => !q.groupId).map(q => this.effective(q));
  }

  listForGroup(groupId: string): UserQuestion[] {
    return this.store.listWhere<UserQuestion>(QUESTION_KIND, { groupId }).map(q => this.effective(q));
  }

  /**
   * The answers start a new task that repeats the original request word for word, so the action guard still binds to
   * what the user asked; the answer text rides along as data and can never authorise a tool on its own.
   */
  answer(questionId: string, input: { answers: Record<string, string>; expectedRevision: number; requestId: string }) {
    text(input.requestId, '请求标识', 160);
    const question = this.get(questionId);
    const origin = this.store.get<TaskRecord>('task', question.taskId);
    if (!origin) throw new AppError('任务不存在', 404);
    const userAnswers: UserAnswers = {
      questionId,
      title: question.title,
      items: question.questions.map(item => ({ prompt: item.prompt, answer: this.answerFor(item, input.answers) })),
    };
    const answer: Pick<SendOptions, 'answers' | 'rerunOf' | 'revisionOf' | 'guard' | 'onAdmitted'> = {
      answers: { userAnswers, display: displayAnswers(userAnswers) },
      rerunOf: origin,
      // 继续修改 asked first: the answer's reply is still the next version of that result.
      ...(origin.revisionOf ? { revisionOf: origin.revisionOf } : {}),
      guard: () => {
        const current = this.get(questionId);
        if (current.status !== 'pending') throw new AppError(STALE, 409);
        if (current.revision !== input.expectedRevision) throw new AppError(STALE, 409);
        // Two runs of the same request side by side could both act; the first must have settled.
        const asking = this.store.get<TaskRecord>('task', question.taskId);
        if (asking && ['queued', 'running'].includes(asking.status)) throw new AppError(STILL_RUNNING, 409);
        // A member named in the request who has left since makes the card unanswerable, rather than a confusing @
        // error. Checked in the admission, so a replay of an admitted answer still returns it.
        if (origin.groupId) {
          const members = this.groupSender().get(origin.groupId).memberBotIds;
          if ((origin.groupMentions ?? []).some(id => !members.includes(id))) throw new AppError(MEMBER_LEFT, 409);
        }
      },
      onAdmitted: admitted => {
        const current = this.get(questionId);
        this.store.put(QUESTION_KIND, questionId, {
          ...current,
          status: 'answered',
          answers: Object.fromEntries(question.questions.map((item, i) => [item.id, userAnswers.items[i].answer])),
          answerTaskId: admitted.taskId,
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        } satisfies UserQuestion);
      },
    };
    // A group's question is answered in the group: the same members and the group's own admission checks.
    const task = origin.groupId
      ? this.groupSender().send(origin.groupId, {
        content: origin.prompt, mentions: origin.groupMentions ?? [], clientRequestId: input.requestId, answer,
        // 继续修改 in the group asked first: the author's reply is still the next version of that result.
        ...(origin.groupReworks ? { revisionOf: origin.groupReworks.deliverableId } : {}),
      })
      : this.tasks.send(question.botId, origin.prompt, input.requestId, answer);
    return { question: this.get(questionId), task };
  }

  dismiss(questionId: string, expectedRevision: number): UserQuestion {
    return this.store.transaction(() => {
      const question = this.get(questionId);
      // An archived group is read-only, like its messages.
      if (question.groupId) this.groupSender().active(question.groupId);
      if (question.status === 'dismissed') return question;
      if (question.status !== 'pending' || question.revision !== expectedRevision) throw new AppError(STALE, 409);
      const updated: UserQuestion = {
        ...question,
        status: 'dismissed',
        revision: question.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      this.store.put(QUESTION_KIND, questionId, updated);
      return updated;
    });
  }

  private answerFor(item: QuestionItem, answers: Record<string, string>): string {
    const raw = answers && typeof answers === 'object' ? answers[item.id] : undefined;
    const answer = text(raw, `“${item.prompt}”的回答`, QUESTION_ANSWER_MAX);
    if (item.kind === 'choice' && !item.options?.includes(answer)) {
      throw new AppError(`“${item.prompt}”请从给出的选项中选择`);
    }
    return answer;
  }

  /** Bots, plans, hand-offs, cards and commands are bound to this task; re-running the request would repeat them. */
  private acted(task: TaskRecord): boolean {
    if (task.createdBotId || task.routineResult || taskDelegations(task).length
      || this.store.get<{ page?: object }>('deliverable', `dlv:${task.taskId}`)?.page) return true;
    const cards = (task.proposalIds ?? []).map(id => this.store.get<ActionProposal>('action-proposal', id));
    // An explicit 记住 makes its card at admission; the follow-up never makes it again, so it does not count.
    if (cards.some(card => card && card.tool !== 'remember')) return true;
    return this.store.db.prepare('SELECT 1 FROM command_runs WHERE task_id=? LIMIT 1').get(task.taskId) !== undefined;
  }

  /**
   * Cancel and recall expire their cards in their own transaction (TaskService); a pending card left from before
   * that existed is still shown as expired here, without writing on a read.
   */
  private effective(question: UserQuestion): UserQuestion {
    if (question.status !== 'pending') return question;
    return effectiveQuestion(question, this.store.get<TaskRecord>('task', question.taskId));
  }
}
