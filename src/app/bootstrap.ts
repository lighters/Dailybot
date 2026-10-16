import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from '../bots/service.js';
import { TaskService } from '../tasks/service.js';
import { PiAdapter, type TestHooks } from '../runtime/pi-adapter.js';
import { RequestBudget } from '../runtime/budget.js';
import { Dispatcher } from '../tasks/dispatcher.js';
import { ModelService } from '../models/service.js';
import { WorkspaceService } from '../bots/workspace.js';
import { LibraryService } from '../bots/library.js';
import { HandoffService } from '../tasks/handoff.js';
import { ProposalService } from '../tasks/proposals.js';
import { BotCapabilityService } from '../bots/capabilities.js';
import { WebCapability } from '../capabilities/web.js';
import { searchProviderFromEnv, type SearchProvider } from '../connectors/search.js';
import { SummaryService } from '../bots/summary.js';
import { ModelHealth } from '../models/routing/health.js';
import { ModelRouter } from '../models/routing/router.js';
import type { Provider } from '@earendil-works/pi-ai';

export interface AppOptions {
  dataDir: string;
  delayMs?: number;
  maxRequests?: number;
  testHooks?: TestHooks;
  searchProvider?: SearchProvider;
  /** Test-only fake model providers, registered and routed like the built-in ones. */
  testProviders?: Provider[];
}
export async function openApplication(options: AppOptions) {
  const dir = resolve(options.dataDir); await mkdir(dir, { recursive: true, mode: 0o700 });
  // An OS-backed SQLite exclusive lock survives no process: SIGKILL releases it automatically.
  const lock = new DatabaseSync(join(dir, 'host-lock.sqlite'));
  try { lock.exec('PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;'); }
  catch { lock.close(); throw new Error('Dailybot 数据目录已由另一个宿主占用'); }
  let store: ProductStore | undefined; let runtime: PiAdapter | undefined;
  let modelService: ModelService | undefined;
  let workspaceService: WorkspaceService | undefined;
  try {
    store = new ProductStore(join(dir, 'product.sqlite'));
    store.pruneEvents(new Date());
    store.db.prepare("UPDATE calls SET status='interrupted' WHERE status='reserved'").run();
    const bots = new BotService(store);
    const capabilities = new BotCapabilityService(store, bots);
    modelService = new ModelService(dir, store, new RequestBudget(store, options.testHooks), options.testProviders);
    const models = modelService;
    const health = new ModelHealth(store);
    const router = new ModelRouter({ models: models.models, health });
    await router.refresh();
    const tasks = new TaskService(
      store,
      bots,
      options.maxRequests,
      options.delayMs ?? 1000,
      () => models.selection(),
      capabilities,
      task => router.route(task)
    );
    for (const task of tasks.list().filter(t => ['queued', 'running'].includes(t.status))) tasks.patch(task.taskId, { recoveredAt: new Date().toISOString(), phase: '宿主恢复 · 等待继续执行' });
    const workspace = workspaceService = new WorkspaceService(store, tasks, bots, options.testHooks, () => router.connected());
    const library = new LibraryService(store, bots);
    const handoffs = new HandoffService(store, tasks, bots, capabilities, task => router.route(task));
    const proposals = new ProposalService(store, bots, workspace, tasks);
    const summaries = new SummaryService(store, tasks, bots);
    tasks.setSummaryService(summaries);
    const searchProvider =
      options.searchProvider ?? searchProviderFromEnv(process.env);
    const web = new WebCapability(
      store,
      tasks,
      bots,
      capabilities,
      undefined,
      searchProvider
    );
    runtime = await PiAdapter.open(
      join(dir, 'runtime.sqlite'),
      store,
      tasks,
      options.testHooks,
      bots,
      models,
      workspace,
      handoffs,
      proposals,
      web,
      searchProvider,
      health
    );
    // Repair cancellation before allowing another run to resume the shared Pi scheduler.
    for (const task of tasks.list().filter(t => t.cancellationPending)) {
      await runtime.cancel(task.runId); tasks.settleCancel(task.taskId);
    }
    const dispatcher = new Dispatcher(tasks, runtime, store, options.testHooks ?? {});
    const product = store; const pi = runtime; let closed = false;
    const archiveBot = async (id: string) => {
      bots.beginArchive(id);
      await Promise.all(tasks.list(id).filter(t => ['queued', 'running'].includes(t.status)).map(t => dispatcher.cancel(t.taskId)));
      return bots.finishArchive(id);
    };
    for (const bot of bots.list().filter(b => b.status === 'archiving')) await archiveBot(bot.botId);
    return {
      store: product,
      bots,
      tasks,
      models,
      router,
      health,
      workspace,
      library,
      handoffs,
      proposals,
      capabilities,
      web,
      searchProvider,
      summaries,
      runtime: pi,
      dispatcher,
      onDelta: (listener: (delta: { taskId: string; text: string }) => void) =>
        pi.onDelta(listener),
      activeDeltas: () => pi.activeDeltas(),
      cancelTask: (id: string) => dispatcher.cancel(id),
      archiveBot,
      waitForTask: (id: string, timeoutMs?: number) =>
        dispatcher.wait(id, timeoutMs),
      metrics: () => ({
        modelRequests: product.calls(),
        liveRequests: product.liveCalls(),
        maxConcurrentRequests: pi.budget.maxConcurrent,
        provider: models.selection().providerId,
      }),
      async close() {
        if (closed) return;
        closed = true;
        workspace.close();
        await models.close();
        await dispatcher.close();
        product.close();
        lock.exec('ROLLBACK');
        lock.close();
      },
    };
  } catch (error) { workspaceService?.close(); await modelService?.close(); await runtime?.close(); store?.close(); lock.exec('ROLLBACK'); lock.close(); throw error; }
}
export type Application = Awaited<ReturnType<typeof openApplication>>;
