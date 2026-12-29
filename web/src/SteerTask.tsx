import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { canSteer, CORRECTION_SEPARATOR, MESSAGE_MAX, type TaskRecord } from '../../src/contracts/domain';
import { api, ApiError } from './api';
import { useModal } from './modal';
import { intentRequestId, type RequestIntent } from './request-id';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';

type Target = Pick<TaskRecord, 'botId' | 'taskId' | 'revision'>;

/** A lost acknowledgement must not turn into a second request or change which job is being edited. */
export async function submitCorrection(target: Target, content: string, requestId: string) {
  const base = '/api/bots/' + encodeURIComponent(target.botId);
  try {
    return await api<TaskRecord>(base + '/tasks/' + encodeURIComponent(target.taskId) + '/steer',
      { content, revision: target.revision, requestId }, 'POST', AbortSignal.timeout(15_000));
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
    const receipt = await api<TaskRecord>(base + '/messages/requests/' + encodeURIComponent(requestId),
      undefined, 'GET', AbortSignal.timeout(8_000)).catch(() => undefined);
    if (receipt?.steerFrom === target.taskId && receipt.revision === target.revision + 1) return receipt;
    throw new Error('还没确认修改是否送达。请检查连接后重试，同一条修改只会接收一次。');
  }
}

/** Lives outside the running card so a late completion while typing cannot silently discard an edit. */
export function SteerTaskDialog({ target, current, onClose, onChanged, onFollowUp }: {
  target: Target;
  current?: TaskRecord;
  onClose: () => void;
  onChanged?: () => Promise<void> | void;
  onFollowUp?: (text: string) => boolean;
}) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const intent = useRef<RequestIntent>(undefined);
  const sending = useRef(false);
  const form = useModal(busy ? undefined : onClose, { wrapTab: true });
  const title = useId();
  const canApply = current && current.revision === target.revision && canSteer(current);
  const available = onFollowUp ? MESSAGE_MAX : MESSAGE_MAX - (current?.prompt.length ?? 0) - CORRECTION_SEPARATOR.length;
  const tooLong = input.trim().length > available;
  const submit = async () => {
    if (sending.current || !canApply || tooLong || !input.trim()) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      await submitCorrection(target, input.trim(), intentRequestId(intent, input.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : '未能更新，请稍后再试。');
      setBusy(false);
      sending.current = false;
      return;
    }
    onClose();
    void onChanged?.();
  };
  return createPortal(
    <div className="modal-backdrop confirm-dialog">
      <section ref={form} className="recall-dialog steer-dialog" role="dialog" aria-modal="true" aria-labelledby={title}>
        <h2 id={title}>改这次</h2>
        {current?.prompt && !current.messageRecalledAt && <blockquote>{current.prompt}</blockquote>}
        <label>这次怎么改？
          <textarea autoFocus rows={3} placeholder="例如，改成周四，只保留日期" value={input}
            readOnly={busy} onChange={event => { setInput(event.target.value); setError(''); }} />
        </label>
        {busy || canApply
          ? <p>停下原任务，用同一份资料重新处理。仅限读取，不改变计划或长期偏好。</p>
          : onFollowUp ? <p role="status">原稿已完成。可以把修改带回输入框，核对原稿和资料后再发送。</p>
            : <SettingsNotice error>原任务已结束或状态已变。可以复制上面的修改，回到聊天继续。</SettingsNotice>}
        {tooLong && (canApply || onFollowUp) && <SettingsNotice error>
          {canApply ? '加上原要求后超过字数限制' : '超过字数限制'}，请减少 {input.trim().length - available} 字。
        </SettingsNotice>}
        {error && <SettingsNotice error>{error}</SettingsNotice>}
        <div className="recall-actions">
          <SettingsButton onClick={onClose} disabled={busy}>取消</SettingsButton>
          {onFollowUp && !busy ? (
            <SettingsButton className="primary" disabled={tooLong || !input.trim()} onClick={() => {
              if (onFollowUp(input.trim())) onClose();
              else setError('聊天草稿已变化，未覆盖。请复制修改后回到聊天。');
            }}>从原稿继续</SettingsButton>
          ) : (
            <SettingsButton className="primary" busy={busy} onClick={() => void submit()}
              disabled={!canApply || tooLong || !input.trim()}>{busy ? '正在提交…' : '应用修改'}</SettingsButton>
          )}
        </div>
      </section>
    </div>,
    document.body,
  );
}
