import type { TaskRecord } from './domain.js';

export interface MeetingClaim {
  kind: 'action' | 'decision' | 'progress';
  text: string;
  owner?: string;
  due?: string;
}

export interface MeetingRow {
  claim: MeetingClaim;
  match: { text: boolean; owner: boolean; due: boolean };
  quotes: { source: number; offset: number; line: number; text: string }[];
  conflict?: true;
  omitted?: true;
}

export interface MeetingSource {
  service: string;
  /** The file's own scope label, never an app read receipt. */
  scope?: '手动摘录' | '访客摘录' | '公开快照' | '公开章节';
  title: string;
  readAt: string;
  revision?: number;
  /** No body, link, account binding, digest or secret leaves the host. */
  state: 'exact' | 'partial' | 'changed' | 'unavailable';
}

export interface MeetingReview {
  sources: MeetingSource[];
  rows: MeetingRow[];
  omitted?: true;
}

export const MEETING_REASON_LIMIT = 200;
export const FEEDBACK_LABELS = { usable: '可以使用', edit: '需要修改', pending: '暂时存疑' } as const;

export interface MeetingFeedback {
  decision: keyof typeof FEEDBACK_LABELS;
  reason?: string;
  createdAt: string;
}

export interface MeetingComparison extends MeetingReview {
  feedback: MeetingFeedback[];
  choices: { taskId: string; title: string; readAt: string; revision?: number }[];
  previous?: MeetingReview;
}

export function meetingRequest(task: TaskRecord) {
  const context = task.prompt + ' ' + (task.appSourceReceipt?.title ?? '');
  return /纪要|会议|例会|周会|行动项|meeting minutes|action items/iu.test(context)
    || (/交付人|负责人|责任人/u.test(task.prompt) && /截止|期限|日期/u.test(task.prompt));
}

export function canCheckMeeting(task: TaskRecord, body = task.response ?? ''): boolean {
  const source = task.appSource;
  if (source) {
    const wecom = source.connectorId === 'wecom';
    const document = (wecom || source.connectorId === 'feishu') && source.resource.startsWith('page:')
      && task.appSourceReceipt?.wecomPage !== 'sheet';
    if (!document && !(wecom && source.resource === 'account:meetings')) return false;
  }
  return task.status === 'succeeded' && (task.origin === 'chat' || task.origin === 'routine')
    && !task.messageRecalledAt && !task.groupId && !task.fromCard && !task.parentTaskId && !task.mailSnapshot
    && ((meetingRequest(task) && !!(source || task.libraryContext?.length)) || /行动项|会议决定|会议纪要/u.test(body));
}
