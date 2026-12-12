import type { BotAttachment } from '../../src/contracts/domain';
import { documentSummary } from './library-import';

type AttachmentChipsProps = {
  attachments: BotAttachment[];
  busy: boolean;
  /** Absent in a group: its files are for one message and never join the host's Library. */
  onKeep?: (id: string) => void;
  onDiscard: (id: string) => void;
};

function summary(attachment: BotAttachment): string {
  return attachment.document ? documentSummary(attachment.document) : `${attachment.content.length.toLocaleString('en-US')} 字`;
}

/** Files given for the next message only; in a chat each can still be kept as one of the Bot's notes. */
export function AttachmentChips({ attachments, busy, onKeep, onDiscard }: AttachmentChipsProps) {
  if (attachments.length === 0) return null;
  return (
    <ul className="attachment-chips" aria-label="本次附带的文件">
      {attachments.map(attachment => (
        <li key={attachment.id}>
          <strong>{attachment.title}</strong>
          <span>{summary(attachment)} · 仅本次</span>
          {onKeep && (
            <button type="button" disabled={busy} onClick={() => onKeep(attachment.id)}>
              保存为资料
            </button>
          )}
          <button type="button" disabled={busy} aria-label={`移除 ${attachment.title}`} onClick={() => onDiscard(attachment.id)}>
            移除
          </button>
        </li>
      ))}
    </ul>
  );
}
