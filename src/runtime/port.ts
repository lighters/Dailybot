import type { TaskRecord } from '../contracts/domain.js';
export interface RuntimePort {
  run(task: TaskRecord): Promise<{ conversationId: string; status: 'succeeded' | 'failed'; response: string; error: string }>;
  cancel(runId: string): Promise<void>;
  mappingCount(): Promise<number>;
  close(): Promise<void>;
}
