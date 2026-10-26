import { randomUUID } from 'node:crypto';
import { AppError, settledCardMessage, text, type ActionProposal } from '../../contracts/domain.js';
import type { ProductStore } from '../../storage/product-store.js';
import {
  asRecord,
  asString,
  ConnectorError,
  editableField,
  type ConnectorErrorKind,
  type ConnectorReceipt,
  type EditableTool,
} from './contract.js';
import { frozenConnectorGrants, type ConnectionBinding, type ConnectorConnection, type ConnectorService } from './service.js';

export const EXTERNAL_ACTION = 'external-action';
const PROPOSAL = 'action-proposal';

type ExternalActionStatus = 'sending' | 'succeeded' | 'failed' | 'outcome_unknown' | 'not_sent';

/**
 * One confirmed write to an outside service. It is saved before the request goes out, so a crash mid-send leaves a
 * record to reconcile instead of a silent gap; the marker in the sent body is how reconciliation finds it again.
 */
export interface ExternalAction {
  connection?: ConnectionBinding;
  reconciliationRevoked?: boolean;
  actionId: string;
  proposalId: string;
  taskId: string;
  botId: string;
  connectorId: string;
  tool: string;
  repo: string;
  args: Record<string, unknown>;
  marker: string;
  /** Set only when the user changed the editable text on the card; `args` then already carries finalText. */
  draftText?: string;
  finalText?: string;
  status: ExternalActionStatus;
  receipt?: ConnectorReceipt;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

const UNCERTAIN = '结果不确定：可能已经发送，正在核对';
const MANUAL_CHECK = '结果不确定：可能已经发送。连接或授权已变更，Dailybot 不再自动核对，请到对应应用里查看';
const SENDING = '正在发送';
/** How long after a send a listing that lacks the marker is trusted to mean "not created". */
export const RECONCILE_SETTLE_MS = 60_000;
const DEFINITE: ReadonlySet<ConnectorErrorKind> = new Set(['needs_reauth', 'forbidden', 'not_found', 'invalid', 'rate_limited']);
const NOT_PREPARED = '连接器没有准备好，这次没有发送；请稍后再试，或在设置 → 连接里重新连接';
const NOT_SENT = '核对后确认没有发送成功，可以让助手重新发起';
const NOT_EDITABLE = '这个操作没有可以修改的正文，没有发送';
const EDITED_TEXT = '修改后的正文';

interface ConnectorWriteArgs {
  connectorId: string;
  tool: string;
  repo: string;
  args: Record<string, unknown>;
}

/** The card's args as saved by the write tool; anything else is refused rather than sent. */
function writeArgs(proposal: ActionProposal): ConnectorWriteArgs {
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
  private recovering: Promise<void> = Promise.resolve();

  constructor(private store: ProductStore, private connectors: ConnectorService) {}

  get(actionId: string): ExternalAction | undefined {
    return this.store.get<ExternalAction>(EXTERNAL_ACTION, actionId);
  }

  private writeTool(connectorId: string, name: string): EditableTool {
    const tools: readonly EditableTool[] = this.connectors.plugin(connectorId).writeTools;
    const tool = tools.find(t => t.name === name);
    if (!tool) throw new AppError('这个连接器没有该写入操作', 409);
    return tool;
  }

  /**
   * The user's edit, held to the same limit as the model's draft. An edit equal to the draft is no edit, so an
   * unchanged card stays exactly as it was before R4-09.
   */
  private applyEdit(tool: EditableTool, args: Record<string, unknown>, editedText: string | undefined) {
    if (editedText === undefined) return { args };
    const field = editableField(tool);
    if (!field) throw new AppError(NOT_EDITABLE, 409);
    // Counted in characters, as the schema's maxLength counts the model's draft.
    const finalText = editedText.trim();
    const length = Array.from(finalText).length;
    if (length > field.maxLength || length < field.minLength) {
      throw new AppError(`${EDITED_TEXT}为空或超过 ${field.maxLength} 字`);
    }
    const draftText = asString(args[field.name]);
    if (finalText === draftText || finalText === draftText.trim()) return { args };
    return { args: { ...args, [field.name]: finalText }, edit: { draftText, finalText } };
  }

  private save(action: ExternalAction, patch: Partial<ExternalAction>): ExternalAction {
    const next: ExternalAction = { ...(this.get(action.actionId) ?? action), ...patch, updatedAt: new Date().toISOString() };
    this.store.put(EXTERNAL_ACTION, next.actionId, next);
    return next;
  }

  private settleCard(action: ExternalAction): void {
    const proposal = this.store.get<ActionProposal>(PROPOSAL, action.proposalId);
    if (!proposal) return;
    const next: ActionProposal = { ...proposal, updatedAt: new Date().toISOString() };
    if (action.status === 'succeeded' && action.receipt) {
      next.status = 'confirmed';
      const sent = action.finalText === undefined ? '已发送' : '已按你的修改发送';
      next.result = { summary: `${sent}：${proposal.summary}`, url: action.receipt.url };
      delete next.error;
    } else if (action.status === 'failed' || action.status === 'not_sent') {
      next.status = 'failed';
      next.error = action.error;
    } else {
      next.status = 'confirmed';
      // readBack() never checks these again; the card must not keep promising a check.
      const unreconcilable = action.status === 'outcome_unknown' && (action.reconciliationRevoked || !action.connection);
      next.result = { summary: unreconcilable ? MANUAL_CHECK : UNCERTAIN };
    }
    this.store.put(PROPOSAL, next.proposalId, next);
  }

  /**
   * Claims the card and saves the intent in one synchronous transaction, before any await: two confirms racing,
   * or a dismiss or recall landing meanwhile, can never both get past this point.
   */
  private claim(proposalId: string, editedText?: string): { done: ActionProposal } | { action: ExternalAction } {
    return this.store.transaction(() => {
      const proposal = this.store.get<ActionProposal>(PROPOSAL, proposalId);
      if (!proposal) throw new AppError('提议不存在', 404);
      if (proposal.tool !== 'connector_write') throw new AppError('这不是外部写入提议', 409);
      if (proposal.status !== 'pending') {
        if (proposal.status === 'confirmed') return { done: proposal };
        throw new AppError(settledCardMessage(proposal.status, '确认'), 409);
      }
      const write = writeArgs(proposal);
      const { args, edit } = this.applyEdit(this.writeTool(write.connectorId, write.tool), write.args, editedText);
      // A grant revoked or a connector removed after the card was shown stops the send.
      const granted = frozenConnectorGrants(this.store, proposal.botId)
        .some(g => g.connectorId === write.connectorId && g.resources.includes(write.repo));
      if (!granted) throw new AppError('这个仓库已不再授权给该助手，没有发送', 409);
      const connection = this.connectors.binding(write.connectorId);
      const proposedBinding = asRecord(proposal.args.connection);
      if (proposedBinding.principalKey && (proposedBinding.principalKey !== connection.principalKey
        || proposedBinding.connectionRevision !== connection.connectionRevision)) {
        throw new AppError('连接账号已更新，请重新发起操作', 409);
      }
      const now = new Date().toISOString();
      const actionId = randomUUID();
      const action: ExternalAction = {
        actionId,
        connection,
        proposalId,
        taskId: proposal.taskId,
        botId: proposal.botId,
        connectorId: write.connectorId,
        tool: write.tool,
        repo: write.repo,
        args,
        marker: `dailybot:${actionId}`,
        ...edit,
        status: 'sending',
        createdAt: now,
        updatedAt: now,
      };
      this.store.put(EXTERNAL_ACTION, actionId, action);
      const sending: ActionProposal = {
        ...proposal,
        status: 'confirmed',
        actionId,
        ...(edit ? { edit } : {}),
        result: { summary: SENDING },
        updatedAt: now,
      };
      this.store.put(PROPOSAL, proposalId, sending);
      return { action };
    });
  }

  /** Confirming the card is the user's authorisation for exactly this content (with their edit, if any), sent once. */
  async confirm(proposalId: string, requestId: string, editedText?: string): Promise<ActionProposal> {
    text(requestId, '请求标识', 160);
    const claimed = this.claim(proposalId, editedText);
    if ('done' in claimed) return claimed.done;
    let action = claimed.action;
    let connection: ConnectorConnection;
    try {
      connection = action.connection
        ? await this.connectors.boundConnection(action.connectorId, action.connection)
        : await this.connectors.connection(action.connectorId);
    } catch (error) {
      // Nothing went out: the connection (token, program directory) could not even be prepared.
      if (error instanceof ConnectorError && error.kind === 'needs_reauth') {
        this.connectors.markNeedsReauth(action.connectorId, action.connection);
      }
      const readable = error instanceof ConnectorError || error instanceof AppError;
      action = this.save(action, { status: 'failed', error: readable ? error.message : NOT_PREPARED });
      this.settleCard(action);
      return this.store.get<ActionProposal>(PROPOSAL, proposalId) ?? this.missing();
    }
    try {
      if ((action.connection && !this.connectors.matchesBinding(action.connectorId, action.connection))
        || !this.connectors.grantedNow(action.botId, action.connectorId, action.repo)) {
        throw new ConnectorError('forbidden', '连接或资源授权已变更，这次没有发送');
      }
      const receipt = await connection.send(action.tool, action.args, action.repo, action.marker);
      action = this.save(action, { status: 'succeeded', receipt });
    } catch (error) {
      // Only a refusal the service stated (or no usable token) proves nothing was created; anything else may have.
      if (error instanceof ConnectorError && DEFINITE.has(error.kind)) {
        if (error.kind === 'needs_reauth') this.connectors.markNeedsReauth(action.connectorId, action.connection);
        action = this.save(action, { status: 'failed', error: error.message });
      } else {
        action = this.save(action, { status: 'outcome_unknown', error: UNCERTAIN });
        this.settleCard(action);
        return this.reconcileAction(action);
      }
    }
    this.settleCard(action);
    return this.store.get<ActionProposal>(PROPOSAL, proposalId) ?? this.missing();
  }

  private missing(): never {
    throw new AppError('提议不存在', 404);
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

  private async reconcileAction(stale: ExternalAction): Promise<ActionProposal> {
    // Startup recovery works from a snapshot; another reconcile may have settled this action meanwhile.
    const action = this.get(stale.actionId) ?? stale;
    const next = action.status === 'outcome_unknown' ? await this.readBack(action) : action;
    this.settleCard(next);
    return this.store.get<ActionProposal>(PROPOSAL, action.proposalId) ?? this.missing();
  }

  private async readBack(action: ExternalAction): Promise<ExternalAction> {
    if (action.reconciliationRevoked) return action;
    try {
      const { connectorId, tool, args, repo, marker, createdAt } = action;
      const connection = action.connection
        ? await this.connectors.boundConnection(connectorId, action.connection, true)
        : undefined;
      // Legacy actions have no provable original identity; leave them unknown instead of using today's account.
      if (!connection) return action;
      const beforeDispatch = this.get(action.actionId);
      if (beforeDispatch?.reconciliationRevoked) return beforeDispatch;
      const found = await connection.reconcile(tool, args, repo, marker, createdAt);
      const latest = this.get(action.actionId);
      if (latest?.reconciliationRevoked) return latest;
      // Lists can lag a write, so "not there" right after the send is not believed.
      const settled = Date.now() - Date.parse(action.createdAt) >= RECONCILE_SETTLE_MS;
      if (found && found !== 'absent') return this.save(action, { status: 'succeeded', receipt: found, error: undefined });
      if (found === 'absent' && settled) return this.save(action, { status: 'not_sent', error: NOT_SENT });
    } catch {
      // Could not read back: the outcome stays unknown and nothing is resent.
    }
    return action;
  }

  /**
   * At startup: a send interrupted by a crash may have landed, so it is reconciled, never replayed. Runs in the
   * background so a slow service cannot hold up the host; whenRecovered() lets callers wait for it.
   */
  startRecovery(): void {
    // Every action already settles to a product state inside; nothing here may reject unhandled.
    this.recovering = this.recover().catch(() => undefined);
  }

  whenRecovered(): Promise<void> {
    return this.recovering;
  }

  private async recover(): Promise<void> {
    const stuck = this.store.listWhere<ExternalAction>(EXTERNAL_ACTION, { status: ['sending', 'outcome_unknown'] });
    for (const action of stuck) {
      const unknown = action.status === 'sending' ? this.save(action, { status: 'outcome_unknown', error: UNCERTAIN }) : action;
      // A card removed since then leaves nothing to show; the action record keeps the outcome.
      await this.reconcileAction(unknown).catch(() => undefined);
    }
  }
}
