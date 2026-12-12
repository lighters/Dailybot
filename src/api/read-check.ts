import type { Application } from '../app/bootstrap.js';
import { ConnectorError } from '../connectors/framework/contract.js';
import { readProof } from '../connectors/read-proof.js';
import { APP_SOURCE_CHANGED, type AppSource, type AppSourceReceipt } from '../contracts/app-source.js';
import { AppError } from '../contracts/domain.js';
import { readCheckKind, type ReadCheck } from '../contracts/read-check.js';

/** The client can only identify a granted source. The host chooses exactly which read to try. */
function trial({ connectorId, resource }: AppSource, receipt: AppSourceReceipt): { name: string; args: Record<string, unknown> } {
  switch (readCheckKind(connectorId, resource, receipt.wecomPage)) {
    case 'issues': return { name: 'gitee_list_issues', args: { repo: resource, state: 'all', limit: 1 } };
    case 'messages': return { name: 'feishu_read_messages', args: { chat: resource, limit: 1 } };
    case 'doc': return { name: connectorId === 'wecom' ? 'wecom_read_doc' : 'feishu_read_doc', args: { page: resource } };
    case 'sheet': return { name: 'wecom_read_sheet', args: { page: resource } };
    default: throw new AppError('这类资料暂不支持试读。');
  }
}

function explain(error: ConnectorError): AppError {
  switch (error.kind) {
    case 'needs_reauth': return new AppError('连接已失效，请重新连接。', 401);
    case 'forbidden': return new AppError(error.message, 403);
    case 'not_found': return new AppError('没有找到这项资料，请检查原文是否可见。', 404);
    case 'rate_limited': return new AppError('试读太频繁，请稍后再试。', 429);
    case 'unavailable': return new AppError('暂时无法访问应用，请检查网络或稍后再试。', 503);
    default: return new AppError(error.message);
  }
}

export async function checkAppRead(app: Application, botId: string, source: AppSource, signal: AbortSignal): Promise<ReadCheck> {
  const { connectorId: id, resource } = source;
  function current() {
    if (app.bots.get(botId).status !== 'active') throw new AppError('请先恢复助手再试读。', 409);
    const { appSourceReceipt: receipt, connectorGrants } = app.tasks.freezeConnectorContext(botId, source);
    const binding = connectorGrants?.[0];
    if (!receipt || !binding) throw new AppError(APP_SOURCE_CHANGED, 409);
    return { receipt, binding };
  }
  const { receipt, binding } = current();
  const { name, args } = trial(source, receipt);
  const result = await app.connectors.read(id, name, args, resource, signal, { ...binding, botId }).catch(error => {
    if (!(error instanceof ConnectorError)) throw error;
    // A late answer from a previous account must not invalidate the replacement.
    current();
    if (error.kind === 'needs_reauth' && app.connectors.matchesBinding(id, binding)) app.connectors.markNeedsReauth(id);
    throw explain(error);
  });
  if (current().receipt.wecomPage !== receipt.wecomPage || !app.connectors.matchesBinding(id, binding)) {
    throw new AppError(APP_SOURCE_CHANGED, 409);
  }
  const proof = readProof(source, receipt, name, args, result);
  if (!proof) throw new AppError('无法核对试读结果，请重新选择资料。', 409);
  return { proof, checkedAt: new Date().toISOString() };
}
