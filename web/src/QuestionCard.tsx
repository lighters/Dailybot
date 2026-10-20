import { useState } from 'react';
import type { UserQuestion } from '../../src/contracts/questions.js';
import { QUESTION_ANSWER_MAX } from '../../src/contracts/questions.js';
import { ApiError, api } from './api.js';
import { Icon } from './icons.js';
import { newRequestId } from './request-id.js';

const STATUS_LABELS: Record<UserQuestion['status'], string> = {
  pending: '等你回答',
  answered: '已回答',
  dismissed: '已跳过',
  expired: '已失效',
};

export interface QuestionCardProps {
  question: UserQuestion;
  /** Reloads the chat after the card changed on the host. */
  onSettled: () => Promise<void> | void;
}

/** The bot needs something to go on; the answers start the follow-up, so the card is answered at most once. */
export function QuestionCard({ question, onSettled }: QuestionCardProps) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // One id per card: a double click or a retried request is the same answer, not a second one.
  const [requestId] = useState(newRequestId);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const pending = question.status === 'pending';
  const complete = question.questions.every(item => (answers[item.id] ?? '').trim());
  const set = (id: string, value: string) => setAnswers(prev => ({ ...prev, [id]: value }));

  async function submit() {
    if (!complete || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const trimmed = Object.fromEntries(Object.entries(answers).map(([id, value]) => [id, value.trim()]));
      await api(`/api/questions/${encodeURIComponent(question.questionId)}/answer`, {
        answers: trimmed,
        expectedRevision: question.revision,
        requestId,
      });
      await onSettled();
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败，请重试');
      // Answered elsewhere, skipped or stopped: reload so the card shows what really happened.
      if (e instanceof ApiError && e.status === 409) await onSettled();
    } finally {
      setSubmitting(false);
    }
  }

  async function skip() {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await api(`/api/questions/${encodeURIComponent(question.questionId)}/dismiss`, {
        expectedRevision: question.revision,
      });
      await onSettled();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      setSubmitting(false);
    }
  }

  const status = STATUS_LABELS[question.status];
  return (
    <article className={`question-card status-${question.status}`} aria-label={`提问：${question.title} · ${status}`}>
      <header className="question-card-header">
        <span className="question-badge">
          <Icon name="spark" />
          {pending ? '需要你回答' : '提问'}
        </span>
        <span className={`question-status status-${question.status}`}>{status}</span>
      </header>
      <strong className="question-title">{question.title}</strong>
      <form
        className="question-items"
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}
      >
        {question.questions.map((item, index) => {
          const labelId = `${question.questionId}-${item.id}`;
          const answered = question.answers?.[item.id];
          return (
            <div className="question-item" key={item.id}>
              <span className="question-prompt" id={labelId}>
                {question.questions.length > 1 ? `${index + 1}. ` : ''}
                {item.prompt}
              </span>
              {!pending ? (
                <span className="question-answer">{answered ?? '未回答'}</span>
              ) : item.kind === 'choice' ? (
                // Native radios: one tab stop per question, arrow keys move between options.
                <div className="question-options" role="radiogroup" aria-labelledby={labelId}>
                  {item.options?.map(option => (
                    <label key={option} className={answers[item.id] === option ? 'question-option selected' : 'question-option'}>
                      <input
                        type="radio"
                        name={labelId}
                        value={option}
                        checked={answers[item.id] === option}
                        disabled={submitting}
                        onChange={() => set(item.id, option)}
                      />
                      {option}
                    </label>
                  ))}
                </div>
              ) : (
                <textarea
                  className="question-text"
                  aria-labelledby={labelId}
                  rows={2}
                  maxLength={QUESTION_ANSWER_MAX}
                  value={answers[item.id] ?? ''}
                  disabled={submitting}
                  onChange={event => set(item.id, event.target.value)}
                />
              )}
            </div>
          );
        })}
        {pending && (
          <footer className="question-actions">
            <button type="submit" className="question-submit" disabled={!complete || submitting}>
              {submitting ? '正在提交…' : '提交回答'}
            </button>
            <button type="button" className="question-skip" disabled={submitting} onClick={() => void skip()}>
              暂不回答
            </button>
          </footer>
        )}
      </form>
      {question.status === 'answered' && <p className="question-note">已按你的回答继续，结果见下一条回复。</p>}
      {question.status === 'expired' && <p className="question-note">这次请求已停止或撤回，卡片不能再回答。</p>}
      {error && <p className="question-error" role="alert">{error}</p>}
    </article>
  );
}
