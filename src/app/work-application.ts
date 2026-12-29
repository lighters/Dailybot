import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openApplication, type AppOptions } from './bootstrap.js';
import type { ProductStore } from '../storage/product-store.js';
import { WorkDatabase, WorkRepository, SharedWorkBudget, WorkArtifactRepository } from '../storage/work-store.js';
import { AppError, text } from '../contracts/domain.js';
import type { BotResult, CapabilityGrant, DelegationRecord, DelegationRequest, SourceDefinition, WorkContext } from '../contracts/work.js';
import { EvidenceService } from '../evidence/service.js';
import { LocalFilesConnector } from '../connectors/local-files.js';
import { CapabilityGateway } from '../capabilities/gateway.js';
import { DelegationService } from '../bots/delegation.js';
import { MeetingService } from '../meetings/service.js';
import { ArtifactService } from '../artifacts/service.js';
import { ScopedTaskAdmission } from '../tasks/work-admission.js';

/** Trusted local composition API. It is deliberately separate from the existing HTTP/UI host. */
export async function openWorkApplication(options: AppOptions) {
  const dir = resolve(options.dataDir);
  const base = await openApplication(options);
  let store: ProductStore | undefined;
  try {
    store = new WorkDatabase(join(dir, 'work.sqlite'));
    // Publish child admissions on the same store the dispatcher observes. A separate connection misses commit events.
    const workStore = store;
    const product = base.store;
    const admission = new ScopedTaskAdmission(product, base.bots, options.delayMs ?? 1000);
    const runs = new WorkRepository(workStore);
    const budget = new SharedWorkBudget(workStore, id => runs.run(id));
    const source = (id: string) => workStore.get<SourceDefinition>('work-source', id);
    const grant = (id: string) => workStore.get<CapabilityGrant>('work-grant', id);
    const evidence = new EvidenceService(workStore, source, grant);
    const files = new LocalFilesConnector(source, evidence);
    const context = (runId: string, botId: string, grantRefs: string[]): WorkContext => {
      const run = runs.run(runId); const bot = base.bots.get(botId);
      if (bot.ownerId !== run.ownerId || bot.status !== 'active') throw new AppError('工作身份不可用', 403);
      return { ownerId: run.ownerId, projectId: run.projectId, runId, botId, taskRevision: run.revision, grantRefs: [...grantRefs] };
    };
    const checkContext = (value: WorkContext) => {
      const current = context(value.runId, value.botId, value.grantRefs);
      if (current.taskRevision !== value.taskRevision || current.ownerId !== value.ownerId || current.projectId !== value.projectId) throw new AppError('工作任务范围或版本已更新', 409);
      if (runs.run(value.runId).status === 'cancelled') throw new AppError('工作任务已取消', 409);
      return current;
    };
    const gateway = new CapabilityGateway({ source, grant, evidence, files, resolveContext: id => {
      const value = workStore.get<WorkContext>('work-invocation', id);
      return value ? checkContext(value) : undefined;
    } });
    const capabilitiesFor = (botId: string) => [...new Set(workStore.list<CapabilityGrant>('work-grant')
      .filter(g => g.botId === botId && !g.revoked && Date.parse(g.expiresAt) > Date.now()).flatMap(g => g.capabilities))];
    const authorize = (request: DelegationRequest) => {
      const run = runs.run(request.parentRunId);
      const bot = base.bots.get(request.botId);
      if (run.ownerId !== request.ownerId || run.projectId !== request.projectId || bot.ownerId !== request.ownerId) throw new AppError('委派范围不符', 403);
      const ctx: WorkContext = { ownerId: request.ownerId, projectId: request.projectId, runId: request.parentRunId,
        botId: request.botId, taskRevision: request.taskRevision, grantRefs: request.grantRefs };
      for (const capability of request.capabilityScope) {
        if (capability !== 'local-files.read' || !request.grantRefs.some(id => {
          const g = grant(id); return g?.grantId === id && !g.revoked && g.ownerId === ctx.ownerId && g.projectId === ctx.projectId && g.botId === ctx.botId &&
            Date.parse(g.expiresAt) > Date.now() && g.capabilities.includes(capability);
        })) throw new AppError('委派权限不可用', 403);
      }
      for (const ref of new Set([...request.inputRefs, ...request.evidenceRefs])) evidence.read(ref, ctx);
    };
    const childTask = (delegationId: string) => workStore.get<{ taskId: string }>('work-child', delegationId);
    const executor = {
      async execute(request: DelegationRequest, signal: AbortSignal): Promise<BotResult> {
        authorize(request);
        if (signal.aborted) throw new AppError('委派已取消', 409);
        workStore.transaction(() => {
          const parent = runs.run(request.parentRunId);
          if (parent.revision !== request.taskRevision || parent.status === 'cancelled') throw new AppError('委派目标已变更或取消', 409);
          if (parent.status === 'queued') workStore.put('work-run', parent.runId, { ...parent, status: 'running' });
        });
        const ctx = context(request.parentRunId, request.botId, request.grantRefs);
        // Bounded extractive context; no parent chat, filesystem paths, credentials or recursive tool access.
        let remaining = Math.max(0, 5500 - request.objective.length);
        let truncated = false;
        const inputs = [...new Set([...request.inputRefs, ...request.evidenceRefs])].map(ref => {
          const snapshot = evidence.read(ref, ctx);
          const content = snapshot.content.slice(0, remaining); remaining -= content.length;
          if (content.length < snapshot.content.length) truncated = true;
          return { evidenceId: ref, content, hash: snapshot.hash };
        });
        const prompt = JSON.stringify({ mode: 'faux-specialist', objective: request.objective, acceptanceCriteria: request.acceptanceCriteria,
          parentRunId: request.parentRunId, taskRevision: request.taskRevision, roleVersion: request.roleVersion, inputs });
        if (prompt.length > 8000) throw new AppError('委派最小上下文超过当前运行时输入上限');
        const task = admission.submit(request, prompt);
        workStore.put('work-child', request.delegationId, { taskId: task.taskId });
        const abort = () => { if (signal.reason !== 'Host shutdown') void base.cancelTask(task.taskId).catch(() => undefined); };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        try {
          let finished = base.tasks.get(task.taskId);
          while (finished.status === 'queued' || finished.status === 'running') {
            await delay(10, undefined, { signal });
            finished = base.tasks.get(task.taskId);
          }
          const count = product.calls(task.runId);
          return { delegationId: request.delegationId, taskRevision: request.taskRevision,
            status: finished.status === 'cancelled' ? 'cancelled' : finished.status === 'failed' ? 'failed' : 'partial',
            summary: finished.response ?? finished.error ?? '模拟任务已取消', artifactRefs: [], evidenceRefs: request.evidenceRefs,
            findings: [], proposedActions: [], uncertainties: ['模拟 Provider 未进行真实专业分析或工具执行', ...(truncated ? ['输入摘录因上下文上限被截断'] : [])], usage: { modelRequests: count } };
        } finally { signal.removeEventListener('abort', abort); }
      },
      async cancel(id: string) { const task = childTask(id); if (task) await base.cancelTask(task.taskId); },
    };
    const delegations = new DelegationService({ store: workStore, executor, budget, evidence, authorize,
      currentRun: id => runs.run(id), bot: id => ({ ...base.bots.get(id), capabilityScope: capabilitiesFor(id) }) });
    const meetings = new MeetingService({ evidence });
    const artifacts = new ArtifactService({ root: join(dir, 'artifacts'), repository: new WorkArtifactRepository(workStore, runs, record => {
      const qualification = workStore.get<{ partial: boolean }>('work-publication', `${record.runId}:${record.revision}:${record.hash}`);
      const children = workStore.list<{ request: DelegationRequest; result?: BotResult }>('delegation').filter(d => d.request.parentRunId === record.runId && d.request.taskRevision === record.revision);
      return !qualification || qualification.partial || children.some(c => c.result?.status !== 'succeeded') ? 'partial' : 'succeeded';
    }), evidence });
    let closed = false;
    return {
      base, runs, budget, evidence, gateway, delegations, meetings, artifacts, context,
      registerSource(input: Pick<SourceDefinition, 'sourceId' | 'projectId' | 'root'>) {
        text(input.sourceId, '来源 ID', 160); text(input.projectId, '项目 ID', 160); text(input.root, '来源路径', 4096);
        const ownerId = base.bots.list().find(b => b.isMain)!.ownerId;
        const canonicalRoot = realpathSync(resolve(input.root));
        if (canonicalRoot === '/' || !statSync(canonicalRoot).isDirectory()) throw new AppError('来源需为明确的资料目录');
        const value: SourceDefinition = { ...input, root: canonicalRoot, ownerId, active: true };
        const existing = source(input.sourceId);
        if (existing && JSON.stringify(existing) !== JSON.stringify(value)) throw new AppError('来源身份冲突，需新建来源 ID', 409);
        workStore.put('work-source', value.sourceId, value); return value;
      },
      grantSource(input: Pick<CapabilityGrant, 'grantId' | 'botId' | 'projectId' | 'sourceIds' | 'expiresAt'>) {
        for (const field of ['grantId', 'botId', 'projectId'] as const) text(input[field], field, 160);
        const bot = base.bots.get(input.botId);
        if (bot.status !== 'active' || !Number.isFinite(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) <= Date.now()) throw new AppError('授权状态或期限无效');
        if (!Array.isArray(input.sourceIds) || !input.sourceIds.length || input.sourceIds.some(id => {
          const s = source(id); return !s || !s.active || s.ownerId !== bot.ownerId || s.projectId !== input.projectId;
        })) throw new AppError('授权资料范围不符', 403);
        const value: CapabilityGrant = { ...input, ownerId: bot.ownerId, sourceIds: [...new Set(input.sourceIds)], capabilities: ['local-files.read'], revoked: false };
        const existing = grant(value.grantId);
        if (existing && JSON.stringify(existing) !== JSON.stringify(value)) throw new AppError('授权身份冲突', 409);
        workStore.put('work-grant', value.grantId, value); return value;
      },
      revokeGrant(id: string) { const value = grant(id); if (!value) throw new AppError('授权不存在', 404); workStore.put('work-grant', id, { ...value, revoked: true }); },
      createRun(input: { runId?: string; originBotId: string; projectId: string; objective: string }) {
        const bot = base.bots.get(input.originBotId);
        if (bot.status !== 'active') throw new AppError('Bot 已归档', 409);
        return runs.createRun({ ...input, runId: input.runId ?? randomUUID(), ownerId: bot.ownerId });
      },
      registerInvocation(id: string, value: WorkContext) {
        text(id, '调用 ID', 160); checkContext(value);
        const existing = workStore.get<WorkContext>('work-invocation', id);
        if (existing && JSON.stringify(existing) !== JSON.stringify(value)) throw new AppError('工具调用身份冲突', 409);
        workStore.put('work-invocation', id, structuredClone(value));
      },
      delegationRequest(input: { delegationId?: string; parentRunId: string; botId: string; objective: string; evidenceRefs?: string[];
        grantRefs?: string[]; maxRequests?: number; deadlineAt?: string }): DelegationRequest {
        const run = runs.run(input.parentRunId); const bot = base.bots.get(input.botId);
        const id = input.delegationId ?? randomUUID();
        const saved = workStore.get<DelegationRecord>('delegation', id)?.request;
        if (saved) {
          if (saved.parentRunId !== run.runId || saved.taskRevision !== run.revision || saved.botId !== bot.botId || saved.objective !== input.objective ||
            saved.maxRequests !== (input.maxRequests ?? 6) || JSON.stringify(saved.evidenceRefs) !== JSON.stringify(input.evidenceRefs ?? []) ||
            JSON.stringify(saved.grantRefs) !== JSON.stringify(input.grantRefs ?? []) || (input.deadlineAt !== undefined && input.deadlineAt !== saved.deadlineAt)) throw new AppError('委派身份与内容冲突', 409);
          return structuredClone(saved);
        }
        const deadlineAt = input.deadlineAt ?? new Date(Date.now() + 15 * 60_000).toISOString();
        if (!Number.isFinite(Date.parse(deadlineAt)) || Date.parse(deadlineAt) > Date.now() + 15 * 60_000 || Date.parse(deadlineAt) <= Date.now()) throw new AppError('委派期限需在未来十五分钟以内');
        return { delegationId: id, parentRunId: run.runId, taskRevision: run.revision, ownerId: run.ownerId, projectId: run.projectId,
          botId: bot.botId, roleVersion: bot.profileVersion, skillVersion: 'none', objective: input.objective, acceptanceCriteria: ['明确区分模拟输出与真实分析'],
          inputRefs: [...(input.evidenceRefs ?? [])], evidenceRefs: [...(input.evidenceRefs ?? [])], capabilityScope: [], grantRefs: [...(input.grantRefs ?? [])],
          budgetReservationId: `reservation:${id}`, maxRequests: input.maxRequests ?? 6, deadlineAt };
      },
      async publishMeeting(value: WorkContext, input: unknown) {
        checkContext(value);
        const extraction = meetings.validate(input, value);
        const refs = [...new Set([...extraction.summary.flatMap(i => i.evidenceRefs), ...extraction.actions.flatMap(i => i.evidenceRefs), ...extraction.conflicts.flatMap(i => i.evidenceRefs)])];
        const content = meetings.render(extraction, value);
        const hash = createHash('sha256').update(content).digest('hex');
        workStore.put('work-publication', `${value.runId}:${value.taskRevision}:${hash}`, { partial: extraction.uncertainties.length > 0 || extraction.conflicts.length > 0 || extraction.actions.some(a => !a.owner || !a.dueAt) });
        // Registration and qualified parent completion occur in the same repository transaction.
        return artifacts.publish(value, content, refs);
      },
      async cancelRun(id: string) {
        workStore.transaction(() => { const run = runs.run(id); workStore.put('work-run', id, { ...run, status: 'cancelled' }); });
        await delegations.cancel(id);
      },
      async recover() { const children = await delegations.recover(); const published = await artifacts.recover(); return { children, published }; },
      async close() {
        if (closed) return;
        closed = true;
        await delegations.suspend();
        await artifacts.flush();
        await base.close();
        workStore.close();
      },
    };
  } catch (error) { store?.close(); await base.close(); throw error; }
}
export type WorkApplication = Awaited<ReturnType<typeof openWorkApplication>>;
