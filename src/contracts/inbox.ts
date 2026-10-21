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
  /** 运行一次: the user started it; the rest ran on schedule. */
  manual?: true;
  /** How many materials the run was given (frozen at admission). */
  materials: number;
  createdAt: string;
}
