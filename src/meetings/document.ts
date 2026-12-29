import { asRecord, type ConnectorToolResult } from '../connectors/framework/contract.js';
import type { TaskRecord } from '../contracts/domain.js';
import { contentHash } from '../evidence/service.js';
import type { ProductStore } from '../storage/product-store.js';

export const MEETING_READ = 'meeting-read';

/** Private locator for one task's selected document. Never persist the source text or a share link. */
export interface DocumentRead {
  taskId: string;
  botId: string;
  binding: string;
  readAt: string;
  tool: 'wecom_read_doc' | 'feishu_read_doc';
  markdown?: true;
  revision?: number;
  digest: string;
  partial?: true;
  ambiguous?: true;
}

export function bindingOf(task: TaskRecord) {
  return contentHash(JSON.stringify([
    task.taskId, task.runId, task.revision, task.botId, task.botSnapshot.ownerId,
    task.appSource, task.appSourceReceipt, task.connectorGrants,
  ]));
}

export function documentRead(task: TaskRecord, tool: string, args: Record<string, unknown>, result?: ConnectorToolResult) {
  const source = task.appSource;
  if (!source?.resource.startsWith('page:') || source.resource !== args.page || result?.items.length !== 1
    || result.coverage?.unavailable || result.coverage?.documentMismatch) return;
  const item = asRecord(result.items[0]);
  const wecom = source.connectorId === 'wecom' && tool === 'wecom_read_doc' && task.appSourceReceipt?.wecomPage !== 'sheet';
  const feishu = source.connectorId === 'feishu' && tool === 'feishu_read_doc' && item.page === source.resource;
  if (!wecom && !feishu) return;
  const content = wecom ? item.content : item.text;
  if (typeof content !== 'string' || !content.trim()) return;
  const revision = wecom ? result.coverage?.documentRevision : item.revision;
  const read: DocumentRead = {
    taskId: task.taskId, botId: task.botId, binding: bindingOf(task), readAt: new Date().toISOString(),
    tool: wecom ? 'wecom_read_doc' : 'feishu_read_doc',
    ...(wecom && args.format === 'markdown' ? { markdown: true } : {}),
    ...(typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0 ? { revision } : {}),
    ...(result.truncated || result.coverage?.partial ? { partial: true } : {}),
    digest: contentHash(content),
  };
  return { read, content };
}

export function sameDocument(a: DocumentRead, b: DocumentRead) {
  return a.binding === b.binding && a.tool === b.tool && a.markdown === b.markdown
    && a.digest === b.digest && a.revision === b.revision;
}

export function recordDocument(store: ProductStore, read: DocumentRead) {
  const previous = store.get<DocumentRead>(MEETING_READ, read.taskId);
  // Repeated reads of different versions during one turn cannot identify which version the reply used.
  if (previous) {
    if (!sameDocument(previous, read)) read.ambiguous = true;
    if (previous.ambiguous) read.ambiguous = true;
    if (previous.partial) read.partial = true;
  }
  store.put(MEETING_READ, read.taskId, read);
}
