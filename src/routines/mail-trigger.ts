// The mail trigger's shape and wording, without host dependencies, so the plan form reads the same words.

/** The only event source so far (R2-19): new mail in a folder granted to the plan's assistant. */
export const MAIL_TRIGGER_SOURCE = 'imap';
/** Not below a plan's shortest interval (5 minutes), as in Grok Bot; one poll per plan per interval. */
export const MAIL_POLL_INTERVAL_MS = 5 * 60_000;
export const MAIL_TRIGGER_FILTER_CHARACTERS = 200;

export interface MailTrigger {
  source: typeof MAIL_TRIGGER_SOURCE;
  mailbox: string;
  /** An address the mail was sent to (To or Cc); `+tag` matches only that plus alias. */
  to?: string;
  from?: string;
  subject?: string;
}

export const mailFolderName = (mailbox: string) => (mailbox.toUpperCase() === 'INBOX' ? '收件箱' : mailbox);

type MailFilters = Pick<MailTrigger, 'to' | 'from' | 'subject'>;

const mailFilters = (trigger: MailFilters): string[] =>
  [
    trigger.to && `收件人 ${trigger.to}`,
    trigger.from && `发件人含“${trigger.from}”`,
    trigger.subject && `主题含“${trigger.subject}”`,
  ].filter((part): part is string => Boolean(part));

export function describeMailTrigger(trigger: MailTrigger): string {
  const filters = mailFilters(trigger);
  return `等邮件：${mailFolderName(trigger.mailbox)}${filters.length ? ` · ${filters.join(' · ')}` : ''}`;
}

/** The confirmation card's words for a plan that waits for mail (the model's arguments, before validation). */
export function describeMailTriggerCard(trigger: MailFilters & { mailbox: string }): string {
  const filters = mailFilters(trigger);
  return `新邮件到达时 · 文件夹：${mailFolderName(trigger.mailbox)} · 条件：${filters.length ? filters.join('、') : '任何新邮件'}`;
}
