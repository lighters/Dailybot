import { AppError, type ActionProposal, type BotDefinition, type TaskRecord } from '../contracts/domain.js';
import { deliverableId, type Deliverable } from '../contracts/deliverable.js';
import { withDigest } from '../contracts/digest.js';
import { pageFacts, taskSimulation } from '../contracts/page-facts.js';
import type { PracticeChange, ResultPractice } from '../contracts/result-practice.js';
import type { ProductStore } from '../storage/product-store.js';
import { resultFormat } from '../skills/result-format.js';
import type { SkillService } from '../skills/service.js';
import { proposalSummary, type ProposalService } from './proposals.js';

const ADOPTION = 'deliverable-adoption';
type Adoption = Pick<Deliverable, 'id' | 'botId' | 'taskId' | 'rootId'> & { adoptedAt: string };
const STALE = '这份成果或采用记录已变化，请重新打开后再试';

function eligible(store: ProductStore, d: Deliverable, task: TaskRecord) {
  const bot = store.get<BotDefinition>('bot', d.botId);
  const facts = pageFacts(d, task);
  return bot?.status === 'active' && bot.ownerId === task.botSnapshot.ownerId && task.botId === d.botId
    && task.taskId === d.taskId && deliverableId(task.taskId) === d.id && !d.groupId && !task.groupId && !task.parentTaskId
    && task.status === 'succeeded' && !task.messageRecalledAt && !task.questionId && !task.routineResult
    && ['chat', 'routine'].includes(task.origin ?? 'chat') && !d.excluded && Boolean((d.page?.content ?? task.response)?.trim())
    && facts.simulated === false && taskSimulation(task) === false && !facts.truncated;
}

function ownDraft(proposal: ActionProposal) {
  return proposal.tool === 'create_skill' && proposal.args.adoptedFormat === true;
}

/** Called within the selection transaction. Removing one edition must not undo adoption of another. */
export function forgetAdoption(store: ProductStore, d: Pick<Deliverable, 'rootId' | 'id' | 'taskId'>) {
  if (store.get<Adoption>(ADOPTION, d.rootId)?.id !== d.id) return;
  store.remove(ADOPTION, d.rootId);
  const task = store.get<TaskRecord>('task', d.taskId);
  for (const id of task?.proposalIds ?? []) {
    const card = store.get<ActionProposal>('action-proposal', id);
    if (card?.taskId === d.taskId && card.status === 'pending' && ownDraft(card)) {
      store.put('action-proposal', id, { ...card, status: 'expired', updatedAt: new Date().toISOString() });
    }
  }
}

/** One local, explicit adoption per root. Saving, viewing or downloading is never a signal. */
export class ResultPracticeService {
  constructor(private store: ProductStore, private proposals: ProposalService, private skills: SkillService) {}

  private mark(d: Deliverable, adopt: boolean) {
    this.store.transaction(() => {
      const previous = this.store.get<Adoption>(ADOPTION, d.rootId);
      if (adopt === (previous?.id === d.id)) return;
      // A different edition moves this root to the end only when explicitly adopted, never on a replay.
      if (previous) forgetAdoption(this.store, previous);
      const { id, taskId, botId, rootId } = d;
      if (adopt) this.store.put(ADOPTION, rootId, { id, taskId, botId, rootId, adoptedAt: new Date().toISOString() });
      this.store.appendEvent({ type: 'task.updated', botId, taskId, data: { deliverableId: id } });
    });
  }

  private suggestion(d: Deliverable, task: TaskRecord) {
    // listWhere returns the two newest records in chronological order. An unrecognized format breaks the streak.
    const [previous, latest] = this.store.listWhere<Adoption>(ADOPTION, { botId: d.botId, order: 'desc', limit: 2 });
    if (latest?.id !== d.id || previous.rootId === d.rootId) return;
    const prior = this.store.get<Deliverable>('deliverable', previous.id);
    const source = this.store.get<TaskRecord>('task', previous.taskId);
    if (!prior || !source || prior.botId !== d.botId || prior.rootId !== previous.rootId || !eligible(this.store, prior, source)) return;
    const format = resultFormat(d.page?.content ?? withDigest(task.response ?? '', task.digest));
    if (!format) return;
    const before = resultFormat(prior.page?.content ?? withDigest(source.response ?? '', source.digest));
    if (before?.name !== format.name || before.body !== format.body) return;
    if (this.skills.list().some(skill => skill.name === format.name)) return;
    const waiting = this.store.listWhere<ActionProposal>('action-proposal', { botId: d.botId, status: ['pending'] });
    if (waiting.some(card => ownDraft(card) && card.args.name === format.name)) return;
    return format;
  }

  practice(d: Deliverable, task: TaskRecord, change?: PracticeChange): ResultPractice {
    if (!eligible(this.store, d, task)) {
      if (change) throw new AppError(STALE, 409);
      return { eligible: false };
    }
    if (change && change.version !== d.version) throw new AppError(STALE, 409);
    if (change && change.action !== 'draft') this.mark(d, change.action === 'adopt');
    const adopted = this.store.get<Adoption>(ADOPTION, d.rootId)?.id === d.id;
    const state: ResultPractice = { eligible: true, adopted };
    const existing = this.proposals.listForTask(task.taskId).find(card => card.tool === 'create_skill');
    if (existing && ownDraft(existing) && existing.status !== 'expired') {
      if (change?.action === 'draft' && existing.status !== 'pending') throw new AppError(STALE, 409);
      return { ...state, proposal: existing };
    }
    const format = adopted && !existing ? this.suggestion(d, task) : undefined;
    if (change?.action !== 'draft') return format ? { ...state, suggestion: format.name } : state;
    if (!format) throw new AppError(STALE, 409);
    // The user's explicit button action authorizes this fixed template only. The model's draft guard is unchanged.
    const args = { ...format, adoptedFormat: true };
    const proposal = this.proposals.create({
      runId: task.runId, taskId: task.taskId, botId: task.botId, tool: 'create_skill', args,
      instruction: '', summary: proposalSummary('create_skill', args, []),
    });
    return { ...state, proposal };
  }
}
