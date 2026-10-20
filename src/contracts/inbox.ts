/**
 * One plan run in the inbox: the same record the system notification came from, so read state matches. Only
 * settled runs have a record (see recordRoutineResult), so a run is either succeeded or failed here.
 */
export interface InboxItem {
  taskId: string;
  botId: string;
  routineName: string;
  status: 'succeeded' | 'failed';
  preview: string;
  unread: boolean;
  /** A watching plan's run that found nothing new; it did not notify. */
  unchanged?: boolean;
  createdAt: string;
}
