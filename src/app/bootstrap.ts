import { realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DAILYBOT_PORTS } from '../service/paths.js';
import { tryAcquireHostLock } from './host-lock.js';
import { readBuildInfo } from './build-info.js';
import { computeHealth, instanceId } from './health.js';
import { FileCredentials } from '../models/credentials.js';
import { AppError } from '../contracts/domain.js';
import type { AnyConnectorPlugin } from '../connectors/framework/contract.js';
import type { ConnectorFetch } from '../connectors/framework/http.js';
import { readPublicMaterial } from '../connectors/public-material.js';
import { desktopReader } from '../connectors/guest-reader.js';
import type { GuestReader } from '../contracts/feishu-guest.js';
import type { WecomCliRelease } from '../connectors/framework/wecom-install.js';
import type { SocketConnect } from '../connectors/framework/imap.js';
import { CONNECTOR_CREDENTIALS_FILE, CONNECTOR_STATE_DIR, ConnectorService } from '../connectors/framework/service.js';
import { ExternalActionService } from '../connectors/framework/actions.js';
import { CONNECTOR_PLUGINS } from '../connectors/plugins/index.js';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from '../bots/service.js';
import { TaskService } from '../tasks/service.js';
import { PiAdapter, type TestHooks } from '../runtime/pi-adapter.js';
import { RequestBudget } from '../runtime/budget.js';
import { Dispatcher } from '../tasks/dispatcher.js';
import { ModelService } from '../models/service.js';
import { parseGatewayUrl } from '../models/free-model.js';
import { readEnterpriseApiKey } from '../models/enterprise.js';
import { WorkspaceService } from '../bots/workspace.js';
import { LibraryService } from '../bots/library.js';
import { DeliverableService } from '../tasks/deliverables.js';
import { PageService } from '../tasks/pages.js';
import { HandoffService } from '../tasks/handoff.js';
import { ProposalService } from '../tasks/proposals.js';
import { GroupChatService } from '../tasks/group-chat.js';
import { QuestionService } from '../tasks/questions.js';
import { SkillService } from '../skills/service.js';
import { MemoryService } from '../bots/memory.js';
import { GoalService } from '../goals/service.js';
import { BotCapabilityService } from '../bots/capabilities.js';
import { WebCapability } from '../capabilities/web.js';
import { searchProviderFromEnv, type SearchProvider } from '../connectors/search.js';
import { SearchChain } from '../connectors/search-chain.js';
import type { fetchPublicPage } from '../connectors/web-fetch.js';
import { SEARCH_CREDENTIALS_FILE, WebSearchService, type SearchFetch } from '../connectors/web-search.js';
import { WeatherCapability } from '../capabilities/weather.js';
import type { WeatherFetch } from '../connectors/weather.js';
import { SummaryService } from '../bots/summary.js';
import { ComputerCapability } from '../computer/capability.js';
import { LocalExecutor } from '../computer/executor.js';
import type { Provider } from '@earendil-works/pi-ai';
import { NotificationService } from '../notifications/service.js';

export interface AppOptions {
  dataDir: string;
  delayMs?: number;
  maxRequests?: number;
  testHooks?: TestHooks;
  /** Test-only clock for persistent recovery deadlines; other product clocks remain unchanged. */
  dispatcherNow?: () => Date;
  searchProvider?: SearchProvider;
  searchFetch?: SearchFetch;
  /** Test-only replacement for reading public pages. */
  pageFetch?: typeof fetchPublicPage;
  /** Test-only replacement for the Open-Meteo HTTP client. */
  weatherFetch?: WeatherFetch;
  /** Test-only fake model providers, registered and routed like the built-in ones. */
  testProviders?: Provider[];
  /** Test-only shell for commands, run without a login profile (default: the user's login zsh). */
  computerShell?: string;
  /** Test-only home directory that bounds command working directories. */
  computerHome?: string;
  /** The port the HTTP server listens on; with DAILYBOT_PORTS, commands may not reach it (RiskPaths.hostPorts). */
  listenPort?: number;
  /** Built-in free model gateway; defaults to DAILYBOT_FREE_GATEWAY_URL, and an untrusted value leaves it unconfigured. */
  freeGatewayUrl?: string;
  /** Enterprise authorization gateway; absent means enterprise models cannot be enabled. */
  enterpriseGatewayUrl?: string;
  /** Host-only direct enterprise key; otherwise read the private enterprise-api-key file in dataDir. */
  enterpriseApiKey?: string;
  /** Test-only connector plugins in place of the built-in ones. */
  connectorPlugins?: readonly AnyConnectorPlugin[];
  /** Test-only replacement for the connectors' HTTP client. */
  connectorFetch?: ConnectorFetch;
  /** Test-only replacement for the bundled Mac client's isolated public document reader. */
  guestReader?: GuestReader;
  /** Test-only official-package replacement; the fixture also omits externally installed WeCom programs. */
  testWecomCliRelease?: WecomCliRelease;
  /** Test-only plain socket to a fake IMAP server in place of TLS. */
  connectorSocket?: SocketConnect;
  /** Explicit development/test fallback allowing Faux simulation when no real model is connected (default: false). */
  testSimulation?: boolean;
}

const LOGIN_SHELL = '/bin/zsh';
const UPDATES_DIR = join('Library', 'Application Support', 'Dailybot Updates');
export async function openApplication(options: AppOptions) {
  const dir = resolve(options.dataDir); await mkdir(dir, { recursive: true, mode: 0o700 });
  const hostInstance = instanceId(dir);
  const lock = tryAcquireHostLock(dir);
  if (!lock) throw new Error('Dailybot 数据目录已由另一个宿主占用');
  const startedAt = new Date();
  const buildInfo = readBuildInfo(resolve('dist'));
  let store: ProductStore | undefined; let runtime: PiAdapter | undefined;
  let modelService: ModelService | undefined;
  let workspaceService: WorkspaceService | undefined;
  let dispatcherService: Dispatcher | undefined;
  try {
    store = new ProductStore(join(dir, 'product.sqlite'));
    store.pruneEvents(new Date());
    store.db.prepare("UPDATE calls SET status='interrupted' WHERE status='reserved'").run();
    const bots = new BotService(store);
    const capabilities = new BotCapabilityService(store, bots);
    const freeGatewayUrl = parseGatewayUrl(options.freeGatewayUrl ?? process.env.DAILYBOT_FREE_GATEWAY_URL);
    const budget = new RequestBudget(store, options.testHooks);
    const enterpriseGatewayInput = options.enterpriseGatewayUrl ?? process.env.DAILYBOT_ENTERPRISE_GATEWAY_URL;
    const enterpriseGatewayUrl = parseGatewayUrl(enterpriseGatewayInput);
    if (enterpriseGatewayInput !== undefined && !enterpriseGatewayUrl) {
      throw new AppError('企业授权网关地址无效，请配置 HTTPS 地址；不会回落到固定授权模式。');
    }
    const enterpriseApiKey = enterpriseGatewayUrl ? undefined : options.enterpriseApiKey ?? await readEnterpriseApiKey(dir);
    modelService = new ModelService(
      dir,
      store,
      budget,
      options.testProviders,
      freeGatewayUrl,
      enterpriseGatewayUrl,
      enterpriseApiKey,
      options.testSimulation === true,
    );
    const models = modelService;
    const { health, router } = models;
    await models.refreshCatalog();
    const tasks = new TaskService(
      store,
      bots,
      options.maxRequests,
      options.delayMs ?? 1000,
      () => models.selection(),
      capabilities,
      task => router.route(task),
      () => models.availability(),
    );
    for (const task of tasks.active()) {
      tasks.patch(task.taskId, {
        recoveredAt: new Date().toISOString(),
        phase: task.recoveryRetry ? '等待恢复重试' : '宿主恢复 · 等待继续执行',
      });
    }
    const workspace = workspaceService = new WorkspaceService(
      store,
      tasks,
      bots,
      options.testHooks,
      () => router.connected(),
      () => models.availability(),
    );
    const library = new LibraryService(store, bots, join(dir, 'library-files'));
    library.sweepAttachments();
    const deliverables = new DeliverableService(store);
    tasks.setDeliverableService(deliverables);
    const pages = new PageService(store);
    tasks.setPageService(pages);
    deliverables.backfill(store.tasksMissingDeliverable());
    const handoffs = new HandoffService(store, tasks, bots, capabilities);
    const memory = new MemoryService(store, bots);
    const skills = new SkillService(store, bots);
    const goals = new GoalService(store, bots, workspace);
    const proposals = new ProposalService(store, bots, workspace, tasks, memory, library, skills, goals);
    tasks.setProposalService(proposals);
    const groups = new GroupChatService(store, bots, tasks);
    proposals.setGroupSender((groupId, input) => groups.send(groupId, input));
    const questions = new QuestionService(store, tasks);
    questions.setGroups(groups);
    const connectorPlugins = options.connectorPlugins ?? CONNECTOR_PLUGINS;
    const connectorSecrets = new FileCredentials(join(dir, CONNECTOR_CREDENTIALS_FILE), '连接器凭据无法读取');
    const connectors = new ConnectorService(store, connectorSecrets, connectorPlugins, options.connectorFetch ?? fetch, {
      stateDir: join(dir, CONNECTOR_STATE_DIR),
      ...(options.connectorSocket ? { connectSocket: options.connectorSocket } : {}),
      testWecomCliRelease: options.testWecomCliRelease,
    });
    await connectors.recover();
    tasks.setConnectorService(connectors);
    workspace.enableConnectorTriggers(connectors);
    const externalActions = new ExternalActionService(store, connectors);
    const summaries = new SummaryService(store, tasks, bots);
    tasks.setSummaryService(summaries);
    const fixedSearch = options.searchProvider ?? searchProviderFromEnv(process.env);
    const webSearch = new WebSearchService(
      join(dir, SEARCH_CREDENTIALS_FILE),
      options.searchFetch ?? fetch,
      fixedSearch !== undefined
    );
    await webSearch.load();
    // Without a host-fixed provider, search falls back from the user's key to the model accounts and Exa.
    const searchChain = fixedSearch
      ? undefined
      : new SearchChain({ user: webSearch, credentials: models.credentials, fetch: options.searchFetch ?? fetch });
    const searchProvider = fixedSearch ?? searchChain;
    const web = new WebCapability(
      store,
      tasks,
      bots,
      capabilities,
      options.pageFetch,
      searchProvider,
      webSearch
    );
    const home = realpathSync(options.computerHome ?? homedir());
    const computer = new ComputerCapability({
      store,
      tasks,
      executor: new LocalExecutor({ shell: options.computerShell ?? LOGIN_SHELL, loginShell: !options.computerShell }),
      home,
      dataDir: realpathSync(dir),
      updatesDir: join(home, UPDATES_DIR),
      hostPorts: options.listenPort === undefined ? DAILYBOT_PORTS : [options.listenPort, ...DAILYBOT_PORTS],
    });
    computer.recover();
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
      health,
      new WeatherCapability(store, tasks, options.weatherFetch),
      computer,
      { plugins: connectorPlugins, service: connectors },
      questions,
      pages
    );
    // A write interrupted by the last shutdown may have landed: reconcile it by reading back, never resend.
    externalActions.startRecovery();
    // Repair cancellation before allowing another run to resume the shared Pi scheduler.
    for (const task of store.pendingCancellations()) {
      await runtime.cancel(task.runId); tasks.settleCancel(task.taskId);
    }
    const dispatcher = dispatcherService = new Dispatcher(tasks, runtime, store, options.testHooks ?? {}, options.dispatcherNow);
    const product = store; const pi = runtime; let closed = false;
    const archiveBot = async (id: string) => {
      bots.beginArchive(id);
      await Promise.all(tasks.active().filter(t => t.botId === id).map(t => dispatcher.cancel(t.taskId)));
      return bots.finishArchive(id);
    };
    for (const bot of bots.list().filter(b => b.status === 'archiving')) await archiveBot(bot.botId);
    const guestSession = new AbortController();
    const reader = options.guestReader ?? desktopReader(guestSession.signal);
    return {
      dataDir: dir,
      store: product,
      connectors,
      guestReaderAvailable: !!reader,
      async previewPublicMaterial(botId: string, url: string, local: boolean) {
        const check = () => {
          if (bots.get(botId).status !== 'active') throw new AppError('请先恢复助手', 409);
          if (!capabilities.get(botId).web) throw new AppError('这位助手未开启读取公开网页', 403);
        };
        check();
        const preview = await readPublicMaterial(url, options.connectorFetch, options.pageFetch, local ? reader : undefined);
        check();
        return preview;
      },
      externalActions,
      bots,
      tasks,
      models,
      router,
      health,
      workspace,
      library,
      deliverables,
      pages,
      memory,
      goals,
      skills,
      handoffs,
      groups,
      proposals,
      questions,
      capabilities,
      web,
      searchProvider,
      searchChain,
      webSearch,
      summaries,
      computer,
      notifications: new NotificationService(product),
      runtime: pi,
      dispatcher,
      onDelta: (listener: (delta: { taskId: string; text: string }) => void) =>
        pi.onDelta(listener),
      activeDeltas: () => pi.activeDeltas(),
      cancelTask: (id: string) => {
        let task = tasks.get(id);
        // The user's stop can arrive after a later revision has already started. Never follow a different chain.
        while (task.supersededBy) {
          const next = tasks.get(task.supersededBy);
          if (next.steerFrom !== task.taskId || next.botId !== task.botId || next.revision !== task.revision + 1) break;
          task = next;
        }
        return dispatcher.cancel(task.taskId);
      },
      // The recall already saved the cancellation intent; the dispatcher stops the run and settles it.
      recallMessage: async (botId: string, messageId: string, conversation = botId) => {
        const result = tasks.recall(botId, messageId, conversation);
        if (result.cancel && result.task) await dispatcher.cancel(result.task.taskId);
        // Each stop is already saved; one that throws must not keep the others running until a restart.
        await Promise.allSettled(result.alsoStop.map(taskId => dispatcher.cancel(taskId)));
        return { message: result.message, task: result.task && tasks.get(result.task.taskId) };
      },
      archiveBot,
      waitForTask: (id: string, timeoutMs?: number) =>
        dispatcher.wait(id, timeoutMs),
      // `health` above is the model-provider health; this is the host's own liveness report.
      hostHealth: () => computeHealth({
        now: new Date(),
        startedAt,
        schemaVersion: product.schemaVersion(),
        activeTasks: tasks.active().length,
        version: buildInfo,
        routineTickAt: workspace.lastTickAt,
        dispatcherTickAt: dispatcher.lastTickAt,
        routineWakeAt: workspace.nextWakeAt,
        dispatcherWakeAt: dispatcher.nextWakeAt,
        recoveryPersistenceFailed: dispatcher.hasRecoveryFailure(),
        instance: hostInstance,
      }),
      metrics: () => {
        const availability = models.availability();
        const provider = availability.mode === 'live'
          ? 'dailybot'
          : availability.mode === 'simulation' ? 'faux' : 'none';
        return {
          modelRequests: product.calls(),
          liveRequests: product.liveCalls(),
          lastLiveOutcome: product.lastLiveOutcome(),
          maxConcurrentRequests: pi.budget.maxConcurrent,
          provider,
        };
      },
      async close() {
        guestSession.abort();
        if (closed) return;
        closed = true;
        workspace.close();
        dispatcher.stop();
        await Promise.all([workspace.mailTriggers?.close(), workspace.issueWatches?.close()]);
        await models.close();
        try {
          await dispatcher.close();
        } finally {
          try {
            // Recovery writes to the store; let it finish before the store closes.
            await externalActions.whenRecovered();
          } finally {
            try {
              // Login programs finish their last store writes before the product store closes.
              await connectors.close();
            } finally {
              try {
                product.close();
              } finally {
                lock.release();
              }
            }
          }
        }
      },
    };
  } catch (error) {
    workspaceService?.close();
    dispatcherService?.stop();
    try {
      await Promise.all([workspaceService?.mailTriggers?.close(), workspaceService?.issueWatches?.close()]);
      await modelService?.close();
    } finally {
      try {
        if (dispatcherService) await dispatcherService.close();
        else await runtime?.close();
      } finally {
        store?.close();
        lock.release();
      }
    }
    throw error;
  }
}
export type Application = Awaited<ReturnType<typeof openApplication>>;
