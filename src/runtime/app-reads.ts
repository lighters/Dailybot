import { type EntryRecord, type TaskId, type ToolExecutionApi, ToolResultEntry } from '@earendil-works/pi-durable';
import {
  asArray, asRecord, resourceParameter, type AnyConnectorPlugin, type ConnectorReadTool, type ConnectorToolResult,
} from '../connectors/framework/contract.js';
import { readProof } from '../connectors/read-proof.js';
import { isAppSource } from '../contracts/app-source.js';
import type { TaskRecord } from '../contracts/domain.js';
import type { AppReadProof, TaskStep } from '../contracts/events.js';
import { meetingRequest } from '../contracts/meeting-evidence.js';
import { documentRead, recordDocument, type DocumentRead } from '../meetings/document.js';
import type { ProductStore } from '../storage/product-store.js';

type PendingRead = { callId: string; tool: string; proof: AppReadProof; document?: DocumentRead };

/** Match the host's durable execution id, since the model may reuse a call id. Keep only metadata until Pi settles. */
export class AppReads {
  private readonly active = new Map<string, Map<TaskId, PendingRead>>();

  constructor(private readonly store?: ProductStore) {}

  open(task: TaskRecord) {
    if (task.origin !== 'chat' && task.origin !== 'routine') return;
    if (!task.appSource || task.messageRecalledAt || task.groupId || task.parentTaskId || task.fromCard || task.mailSnapshot) return;
    this.active.set(task.taskId, new Map());
  }

  close(taskId: string) {
    this.active.delete(taskId);
  }

  record(
    task: TaskRecord, api: Pick<ToolExecutionApi, 'callId' | 'taskId'>, plugin: AnyConnectorPlugin,
    tool: Pick<ConnectorReadTool, 'name' | 'resource'>, input: unknown, result?: ConnectorToolResult
  ) {
    const calls = this.active.get(task.taskId);
    const { appSource: source, appSourceReceipt: receipt } = task;
    const connectorId = plugin.manifest.id;
    if (!calls || task.messageRecalledAt || !isAppSource(source) || !receipt || source.connectorId !== connectorId) return;
    const args = asRecord(input);
    const grant = task.connectorGrants?.[0];
    if (args[resourceParameter(plugin, tool)] !== source.resource) return;
    if (task.connectorGrants?.length !== 1 || grant?.connectorId !== connectorId ||
      (grant.connectionRevision ?? 0) !== source.revision || grant.resources.length !== 1 || grant.resources[0] !== source.resource) return;
    const proof = readProof(source, receipt, tool.name, args, result);
    if (!proof) return;
    const document = proof.status === 'read' && meetingRequest(task) ? documentRead(task, tool.name, args, result)?.read : undefined;
    calls.set(api.taskId, { callId: api.callId, tool: tool.name, proof, document });
  }

  finish(step: TaskStep, entry?: EntryRecord): AppReadProof | undefined {
    if (step.status === 'running' || entry?.byTaskId === undefined) return;
    const calls = this.active.get(step.taskId);
    const pending = calls?.get(entry.byTaskId);
    if (!pending) return;
    calls?.delete(entry.byTaskId);
    if (pending.tool !== step.toolName || pending.callId !== step.toolCallId) return;
    const message = entry?.model?.[0];
    if (entry.kind !== ToolResultEntry.kind || entry.model?.length !== 1 || message?.role !== 'toolResult' ||
      message.toolCallId !== step.toolCallId || message.toolName !== step.toolName) return;
    if (step.status === 'failed') return { status: 'failed', target: pending.proof.target };
    if (message.isError !== false) return;
    const diagnostics = asArray(asRecord(entry.data).diagnostics);
    const truncated = diagnostics.some(item => asRecord(item).code === 'truncated');
    if (pending.document && this.store) {
      if (truncated) pending.document.partial = true;
      recordDocument(this.store, pending.document);
    }
    return truncated ? { ...pending.proof, truncated: true } : pending.proof;
  }
}
