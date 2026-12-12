import { type EntryRecord, type TaskId, type ToolExecutionApi, ToolResultEntry } from '@earendil-works/pi-durable';
import {
  asArray, asRecord, asString, resourceParameter, type AnyConnectorPlugin, type ConnectorReadTool, type ConnectorToolResult,
} from '../connectors/framework/contract.js';
import { DOMAINS } from '../connectors/plugins/feishu/domains.js';
import { type AppSource, type AppSourceReceipt, isAppSource } from '../contracts/app-source.js';
import type { TaskRecord } from '../contracts/domain.js';
import type { AppReadProof, TaskStep } from '../contracts/events.js';
import { GITEE_WEB, giteeRepoParts, validAppReadUrl } from '../contracts/work-link.js';

/** Only the host's typed result and fixed tool operations count. Never copy returned links, names or body text. */
function describe(
  source: AppSource, receipt: AppSourceReceipt, tool: string, args: Record<string, unknown>, result?: ConnectorToolResult
): AppReadProof | undefined {
  const { resource } = source;
  const items = result?.items ?? [];
  const first = asRecord(items[0]);
  const missing = result?.coverage?.unavailable ?? 0;
  function proof(target: string, { count, url, empty }: { count?: number; url?: string; empty?: boolean } = {}): AppReadProof {
    if (!result || (missing && missing >= items.length)) return { status: 'failed', target };
    const status = empty || count === 0 ? 'empty' : 'read';
    return {
      status, target,
      ...(count !== undefined ? { count } : {}),
      ...(result.truncated || result.coverage?.partial || missing ? { truncated: true } : {}),
      ...(status === 'read' && validAppReadUrl(url, source, receipt) ? { url } : {}),
    };
  }

  const count = items.length - missing;
  if (source.connectorId === 'gitee' && receipt.service === 'Gitee' && giteeRepoParts(resource)) {
    const url = `${GITEE_WEB}/${resource}`;
    switch (tool) {
      case 'gitee_list_issues': return proof('Issue 列表', { count, url });
      case 'gitee_list_pulls': return proof('Pull Request 列表', { count, url });
      case 'gitee_list_commits': return proof('提交记录', { count, url });
      case 'gitee_get_issue': {
        if (!result) return proof('Issue 详情');
        const number = asString(args.number);
        if (items.length !== 1 || first.number !== number || !/^I[A-Z0-9]{1,31}$/u.test(number)) return;
        return proof(`Issue ${number}`, { url: `${url}/issues/${number}` });
      }
    }
  }

  if (source.connectorId === 'feishu') {
    const domain = DOMAINS.find(item => item.name === receipt.service);
    if (!domain) return;
    if (tool === 'feishu_read_doc' && resource.startsWith('page:')) {
      if (result && first.page !== resource) return;
      return proof('文档正文', { empty: !asString(first.text).trim() });
    }
    if (!resource.startsWith('chat:')) return;
    const url = `${domain.chatUrl}?openChatId=${resource.slice('chat:'.length)}`;
    if (tool === 'feishu_read_messages') return proof('群消息', { count, url });
    if (tool === 'feishu_get_chat' && (!result || first.chat === resource)) return proof('群资料', { url });
  }

  if (source.connectorId !== 'wecom' || receipt.service !== '企业微信') return;
  if (resource.startsWith('page:')) {
    const id = resource.slice('page:'.length);
    if (tool === 'wecom_read_doc') {
      return proof('文档正文', { empty: !asString(first.content).trim(), url: `https://doc.weixin.qq.com/doc/${id}` });
    }
    if (tool === 'wecom_read_sheet') {
      const url = `https://doc.weixin.qq.com/sheet/${id}`;
      return args.sheet ? proof('单元格数据', { empty: !asString(first.csv).trim(), url })
        : proof('工作表目录', { count: asArray(first.sheets).length, url });
    }
  }
  if (resource === 'mailbox:me') {
    if (tool === 'wecom_search_mail') return proof('邮件列表', { count });
    if (tool === 'wecom_read_mail') return proof('邮件详情', { count });
  }
  if (resource === 'account:meetings') {
    if (tool === 'wecom_list_meetings') return proof('会议列表', { count });
    if (tool === 'wecom_get_meetings') return proof('会议详情', { count });
  }
  if (resource === 'account:calendar') {
    if (tool === 'wecom_list_schedules') return proof('日程列表', { count });
    if (tool === 'wecom_get_schedules') return proof('日程详情', { count });
  }
  if (resource === 'account:contacts' && tool === 'wecom_search_contacts') return proof('通讯录', { count });
}

type PendingRead = { callId: string; tool: string; proof: AppReadProof };

/** Match the host's durable execution id, since the model may reuse a call id. Keep only metadata until Pi settles. */
export class AppReads {
  private readonly active = new Map<string, Map<TaskId, PendingRead>>();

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
    const proof = describe(source, receipt, tool.name, args, result);
    if (proof) calls.set(api.taskId, { callId: api.callId, tool: tool.name, proof });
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
    if (diagnostics.some(item => asRecord(item).code === 'truncated')) return { ...pending.proof, truncated: true };
    return pending.proof;
  }
}
