import type { Deliverable } from './deliverable.js';
import type { TaskRecord } from './domain.js';

export interface PageFacts {
  simulated: boolean | null;
  truncated: boolean;
}

export function taskSimulation(task: TaskRecord): boolean | null {
  if (task.modelUsage?.modelId || task.modelRoute?.candidates?.length || task.model?.mode === 'chatgpt') return false;
  return task.model?.mode === 'simulation' ? true : null;
}

export function pageFacts(page: Deliverable, source?: TaskRecord): PageFacts {
  const task = source && source.taskId === page.taskId && source.botId === page.botId && source.groupId === page.groupId
    ? source : undefined;
  const frozen = page.page?.simulated;
  const simulated = typeof frozen === 'boolean' ? frozen : task ? taskSimulation(task) : null;
  // An explicitly published body is independent of the task's final conversational reply.
  return { simulated, truncated: Boolean(page.truncated || (!page.page && task?.responseTruncated)) };
}

export function pageVersionLabel(version: number): string {
  return Number.isSafeInteger(version) && version > 0 ? `第 ${version} 版` : '版本未记录';
}

export function pageNotices({ simulated, truncated }: { simulated: boolean | null; truncated?: boolean }): string[] {
  const notices: string[] = [];
  if (simulated === true) notices.push('模拟成果，不是真实模型生成');
  if (simulated == null) notices.push('生成方式未记录');
  if (truncated) notices.push('内容已截断，文档不完整');
  return notices;
}
