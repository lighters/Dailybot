export type ProductEventType =
  | 'task.updated'
  | 'message.created'
  | 'message.recalled'
  | 'message.reacted'
  | 'bot.updated'
  | 'routine.updated'
  | 'goal.updated'
  | 'library.updated'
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

export interface TaskStep {
  taskId: string;
  toolCallId: string;
  toolName: string;
  label: string;
  status: 'running' | 'succeeded' | 'failed';
  startedAt: string;
  finishedAt?: string;
}
