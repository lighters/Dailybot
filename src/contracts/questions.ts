// A question card: the bot asks for something it needs before it can go on, the user answers in the card.

/** The record kind of a question card; storage also uses it to publish card events. */
export const QUESTION_KIND = 'user-question';
export const QUESTION_MAX_ITEMS = 3;
export const QUESTION_MAX_OPTIONS = 6;
export const QUESTION_TITLE_MAX = 60;
export const QUESTION_PROMPT_MAX = 200;
export const QUESTION_OPTION_MAX = 60;
export const QUESTION_ANSWER_MAX = 500;
export const QUESTION_ID_MAX = 40;
/** A turn either acts or asks: the answer re-runs the request, so an action taken beside the card would run twice. */
export const WAITING_FOR_ANSWER = '已向用户发出提问卡，等用户回答后会重新处理这条请求，本轮不要执行操作';

export interface QuestionItem {
  id: string;
  prompt: string;
  kind: 'choice' | 'text';
  options?: string[];
}

export interface UserQuestion {
  questionId: string;
  taskId: string;
  botId: string;
  title: string;
  questions: QuestionItem[];
  status: 'pending' | 'answered' | 'dismissed' | 'expired';
  /** Answer text by question id, once answered. */
  answers?: Record<string, string>;
  /** The task that carries the answers on; set together with the answers. */
  answerTaskId?: string;
  /** Asked by a group's host: shown in that group, and the answer is posted there. */
  groupId?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** What the follow-up task carries: the answers as data, beside the original request it continues. */
export interface UserAnswers {
  questionId: string;
  title: string;
  items: { prompt: string; answer: string }[];
}

export type AskResult =
  | { asked: true; questionId: string }
  | { rejected: true; reason: string };
