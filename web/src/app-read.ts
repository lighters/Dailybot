import type { TaskRecord } from '../../src/contracts/domain';
import type { AppSource } from '../../src/contracts/app-source';
import type { AppReadProof, TaskStep } from '../../src/contracts/events';
import { validAppReadUrl } from '../../src/contracts/work-link';

export type ReadTask = Pick<TaskRecord, 'taskId' | 'appSource' | 'appSourceReceipt' | 'messageRecalledAt'>
  & { status?: TaskRecord['status']; error?: string };
export type ReadEntry = { proof: AppReadProof; link?: { url: string; label: string } };
export type RepairSource = (source: AppSource, service?: string) => void;

export function supportsReads(task?: ReadTask): task is ReadTask & { appSource: AppSource } {
  return !!task?.appSource && !task.messageRecalledAt && ['gitee', 'wecom', 'feishu'].includes(task.appSource.connectorId);
}

export function linkLabel(url: string) {
  if (url.startsWith('https://gitee.com/')) return /\/issues\//u.test(url) ? '打开 Issue' : '打开仓库';
  if (url.startsWith('https://doc.weixin.qq.com/')) return url.includes('/sheet/') ? '打开表格' : '打开文档';
  return '打开群聊';
}

/** Steps can outlive their message in the local cache. Never borrow a receipt from a retry or recalled task. */
export function readEntries(task: ReadTask, steps: TaskStep[]) {
  const entries = new Map<string, ReadEntry>();
  for (const { appRead: proof, taskId, status, toolCallId } of steps) {
    if (!proof || taskId !== task.taskId || status === 'running') continue;
    if (status !== 'succeeded' && proof.status !== 'failed') continue;
    const url = proof.url;
    const link = proof.status === 'read' && validAppReadUrl(url, task.appSource, task.appSourceReceipt)
      ? { url, label: linkLabel(url) + (task.appSourceReceipt?.wecomPage === 'doc' ? '（当前版）' : '') } : undefined;
    entries.set(toolCallId, { proof, link });
  }
  return entries;
}

export function readLabel({ status, target, count, truncated }: AppReadProof) {
  const suffix = target ? ' ' + target : '';
  if (status === 'failed') return '读取失败' + suffix;
  const description = status === 'empty' ? '未查到' + suffix
    : '已读取' + suffix + (count === undefined ? '' : ` · ${count} 条`);
  return description + (truncated ? ' · 仅部分内容' : '');
}

export function readSummary(entries: ReadEntry[]) {
  if (entries.length === 1) return readLabel(entries[0].proof);
  const count = (status: AppReadProof['status']) => entries.filter(entry => entry.proof.status === status).length;
  const ok = count('read');
  const empty = count('empty');
  const failed = count('failed');
  return [ok && `已读取 ${ok} 次`, empty && `${empty} 次未查到`, failed && `${failed} 次读取失败`,
    entries.some(entry => entry.proof.truncated) && '仅部分内容'].filter(Boolean).join(' · ');
}
