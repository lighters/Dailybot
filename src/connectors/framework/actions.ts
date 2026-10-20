import { randomUUID } from 'node:crypto';
import { AppError, text, type ActionProposal } from '../../contracts/domain.js';
import type { ProductStore } from '../../storage/product-store.js';
import { asRecord, asString, ConnectorError, type ConnectorReceipt, type ConnectorWriteTool } from './contract.js';
import { frozenConnectorGrants, type ConnectorService } from './service.js';

export const EXTERNAL_ACTION = 'external-action';
const PROPOSAL = 'action-proposal';

export type ExternalActionStatus = 'sending' | 'succeeded' | 'failed' | 'outcome_unknown' | 'not_sent';

/**
 * One confirmed write to an outside service. It is saved before the request goes out, so a crash mid-send leaves a
 * record to reconcile instead of a silent gap; the marker in the sent body is how reconciliation finds it again.
 */
export interface ExternalAction {
  actionId: string;
  proposalId: string;
  taskId: string;
  botId: string;
  connectorId: string;
  tool: string;
  repo: string;
  args: Record<string, unknown>;
  marker: string;
  status: ExternalActionStatus;
  receipt?: ConnectorReceipt;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

const UNCERTAIN = '结果不确定：可能已经发送，正在核对';
const NOT_SENT = '核对后确认没有发送成功，可以让助手重新发起';

export interface ConnectorWriteArgs {
  connectorId: string;
  tool: string;
  repo: string;
  args: Record<string, unknown>;
}

/** The card's args as saved by the write tool; anything else is refused rather than sent. */
export function writeArgs(proposal: ActionProposal): ConnectorWriteArgs {
  const value = asRecord(proposal.args);
  const parsed = {
    connectorId: asString(value.connectorId),
    tool: asString(value.tool),
    repo: asString(value.repo),
    args: asRecord(value.args),
  };
  if (!parsed.connectorId || !parsed.tool || !parsed.repo) throw new AppError('确认卡内容无效', 409);
  return parsed;
}

export class ExternalActionService {
  constructor(private store: ProductStore, private connectors: ConnectorService) {}

  get(actionId: string): ExternalAction | undefined {
    return this.store.get<ExternalAction>(EXTERNAL_ACTION, actionId);
  }

  private writeTool(connectorId: string, name: string): ConnectorWriteTool {
    const tool = this.connectors.plugin(connectorId).writeTools.find(t => t.name === name);
    if (!tool) throw new AppError('这个连接器没有该写入操作', 409);
    return tool;
  }

  private save(action: ExternalAction, patch: Partial<ExternalAction>): ExternalAction {
    const next: ExternalAction = { ...action, ...patch, updatedAt: new Date().toISOString() };
    this.store.put(EXTERNAL_ACTION, next.actionId, next);
    return next;
  }

  private settleCard(action: ExternalAction): void {
    const proposal = this.store.get<ActionProposal>(PROPOSAL, action.proposalId);
    if (!proposal) return;
    const next: ActionProposal = { ...proposal, updatedAt: new Date().toISOString() };
    if (action.status === 'succeeded' && action.receipt) {
      next.status = 'confirmed';
      next.result = { summary: `已发送：${proposal.summary}`, url: action.receipt.url };
      delete next.error;
    } else if (action.status === 'failed' || action.status === 'not_sent') {
      next.status = 'failed';
      next.error = action.error;
    } else {
      next.status = 'confirmed';
      next.result = { summary: UNCERTAIN };
    }
    this.store.put(PROPOSAL, next.proposalId, next);
  }

  /** Confirming the card is the user's authorisation for exactly this content, sent once. */
  async confirm(proposalId: string, requestId: string): Promise<ActionProposal> {
    text(requestId, '请求标识', 160);
    const proposal = this.store.get<ActionProposal>(PROPOSAL, proposalId);
    if (!proposal) throw new AppError('提议不存在', 404);
    if (proposal.tool !== 'connector_write') throw new AppError('这不是外部写入提议', 409);
    if (proposal.status !== 'pending') {
      if (proposal.status === 'confirmed') return proposal;
      throw new AppError(`提议已处于 ${proposal.status} 状态，无法确认`, 409);
    }
    const write = writeArgs(proposal);
    const tool = this.writeTool(write.connectorId, write.tool);
    // A grant revoked or a connector removed after the card was shown stops the send.
    const granted = frozenConnectorGrants(this.store, proposal.botId)
      .some(g => g.connectorId === write.connectorId && g.resources.includes(write.repo));
    if (!granted) throw new AppError('这个仓库已不再授权给该助手，没有发送', 409);
    const http = await this.connectors.http(write.connectorId).catch(error => this.connectors.fail(write.connectorId, error));

    const now = new Date().toISOString();
    const actionId = randomUUID();
    let action: ExternalAction = {
      actionId,
      proposalId,
      taskId: proposal.taskId,
      botId: proposal.botId,
      connectorId: write.connectorId,
      tool: write.tool,
      repo: write.repo,
      args: write.args,
      marker: `dailybot:${actionId}`,
      status: 'sending',
      createdAt: now,
      updatedAt: now,
    };
    this.store.transaction(() => {
      this.store.put(EXTERNAL_ACTION, actionId, action);
      const sending: ActionProposal = { ...proposal, status: 'confirmed', actionId, result: { summary: '正在发送' }, updatedAt: now };
      this.store.put(PROPOSAL, proposalId, sending);
    });

    try {
      const receipt = await tool.send(write.args, { http, repo: write.repo, marker: action.marker });
      action = this.save(action, { status: 'succeeded', receipt });
    } catch (error) {
      if (error instanceof ConnectorError && error.kind === 'uncertain') {
        action = this.save(action, { status: 'outcome_unknown', error: UNCERTAIN });
        this.settleCard(action);
        return this.reconcileAction(action);
      }
      if (error instanceof ConnectorError && error.kind === 'needs_reauth') this.connectors.markNeedsReauth(write.connectorId);
      const message = error instanceof ConnectorError ? error.message : '发送失败';
      action = this.save(action, { status: 'failed', error: message });
    }
    this.settleCard(action);
    return this.store.get<ActionProposal>(PROPOSAL, proposalId) ?? proposal;
  }

  /** Read back by marker; never resends. */
  async reconcile(actionId: string): Promise<ActionProposal> {
    const action = this.get(actionId);
    if (!action) throw new AppError('外部动作不存在', 404);
    if (action.status !== 'outcome_unknown') {
      const proposal = this.store.get<ActionProposal>(PROPOSAL, action.proposalId);
      if (!proposal) throw new AppError('提议不存在', 404);
      return proposal;
    }
    return this.reconcileAction(action);
  }

  private async reconcileAction(action: ExternalAction): Promise<ActionProposal> {
    let next = action;
    try {
      const tool = this.writeTool(action.connectorId, action.tool);
      const http = await this.connectors.http(action.connectorId);
      const receipt = await tool.reconcile(action.args, { http, repo: action.repo, marker: action.marker });
      next = receipt
        ? this.save(action, { status: 'succeeded', receipt, error: undefined })
        : this.save(action, { status: 'not_sent', error: NOT_SENT });
    } catch {
      // Could not read back: the outcome stays unknown and nothing is resent.
      next = action;
    }
    this.settleCard(next);
    const proposal = this.store.get<ActionProposal>(PROPOSAL, action.proposalId);
    if (!proposal) throw new AppError('提议不存在', 404);
    return proposal;
  }

  /** At startup: a send interrupted by a crash may have landed, so it is reconciled, never replayed. */
  async recover(): Promise<void> {
    const stuck = this.store.list<ExternalAction>(EXTERNAL_ACTION).filter(a => a.status === 'sending' || a.status === 'outcome_unknown');
    for (const action of stuck) {
      const unknown = action.status === 'sending' ? this.save(action, { status: 'outcome_unknown', error: UNCERTAIN }) : action;
      await this.reconcileAction(unknown).catch(() => undefined);
    }
  }
}
