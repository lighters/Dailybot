export type ProductEventType =
  | 'task.updated'
  | 'message.created'
  | 'message.recalled'
  | 'message.reacted'
  | 'bot.updated'
  | 'routine.updated'
  | 'goal.updated'
  | 'library.updated'
  | 'document-access.revoked'
  | 'proposal.updated'
  | 'question.updated'
  | 'step.updated'
  | 'settings.updated'
  | 'command.updated'
  | 'notification.updated'
  | 'group.updated';

export interface ProductEvent {
  seq: number;
  type: ProductEventType;
  botId?: string;
  taskId?: string;
  data: Record<string, unknown>;
  createdAt: string;
}

/** Evidence for one host-executed read, independent of how the assistant's reply ended. Never contains the body. */
export interface AppReadProof {
  status: 'read' | 'empty' | 'failed';
  /** A host label, for example a sheet directory rather than the cells of a sheet. */
  target?: string;
  /** Returned records, not the total available in the service. */
  count?: number;
  truncated?: true;
  url?: string;
}

export interface TaskStep {
  taskId: string;
  toolCallId: string;
  toolName: string;
  label: string;
  status: 'running' | 'succeeded' | 'failed';
  startedAt: string;
  finishedAt?: string;
  /** Missing on ordinary tasks and older steps, or when the call could not be verified. */
  appRead?: AppReadProof;
}
