import { PRACTICE_ACTIONS, type PracticeChange } from '../contracts/result-practice.js';
import { ResultPracticeService } from '../tasks/result-practice.js';
import { pageFacts, type PageFacts } from '../contracts/page-facts.js';
import { withDigest, DIGEST_ITEMS_MAX } from '../contracts/digest.js';
import { DELIVERABLE_SELECTIONS, type Deliverable, type DeliverableSelection } from '../contracts/deliverable.js';
import type { PageReferenceInput } from '../contracts/pages.js';
import { BOT_SKILLS_MAX, SKILL_BODY_MAX, SKILL_ID_MAX, SKILL_NAME_MAX, SKILL_WHEN_MAX } from '../contracts/skills.js';
import type { SkillInput } from '../skills/service.js';
import Fastify, { type FastifyRequest } from 'fastify';
import { registerWebFiles } from './web-assets.js';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Application } from '../app/bootstrap.js';
import { APP_ID_LIMIT, APP_RESOURCE_LIMIT, type AppSource } from '../contracts/app-source.js';
import { GITEE_ISSUE_NUMBER } from '../contracts/issue-watch.js';
import { ApiKeyVerificationError } from '../models/key-verification.js';
import type { ModelPreference } from '../models/routing/policy.js';
import { ENTERPRISE_CODE_MAX } from '../models/enterprise.js';
import { registerGroupRoutes } from './group-routes.js';
import { checkAppRead } from './read-check.js';
import { registerMeetingEvidence } from './meeting-evidence.js';
import { canCheckMeeting } from '../contracts/meeting-evidence.js';
import { botResponsibility } from '../bots/responsibility.js';
import { BOT_RESPONSIBILITY_SCHEMA } from '../contracts/bot-responsibility.js';
import { pendingItems } from '../tasks/pending.js';
import { delegationReports, delegationResult } from '../tasks/delegation-report.js';
import { GOAL_ACTIONS, type GoalAction } from '../contracts/goals.js';
import {
  AppError, BOT_PURPOSE_MAX, CHAT_PAGE, CHAT_PAGE_MAX, MESSAGE_MAX, PLAN_NAME_MAX, PLAN_PROMPT_MAX,
  type CreateBotInput, type BotDefinition, type TaskRecord,
} from '../contracts/domain.js';
import { templates } from '../bots/templates.js';
import { ATTACHMENT_BODY_BYTES, ATTACHMENT_BODY_SCHEMA, type AttachmentInput } from '../bots/library.js';
import { DeviceAccess, type DeviceOptions } from '../devices/access.js';
import { chatArtifact, attachment, deliverableDownload } from '../artifacts/chat-artifact.js';
import { pageHtml } from '../artifacts/page-export.js';
import { LIBRARY_CONTEXT_NOTES, LIBRARY_MAX_NOTES } from '../contracts/library-context.js';
import { MEMORY_MAX_CHARACTERS, MEMORY_WHEN_MAX, type MemoryLayer } from '../contracts/memory.js';
import { QUOTE_LISTING_CHARACTERS, REACTION_EMOJIS } from '../contracts/message-actions.js';
import { QUESTION_ANSWER_MAX, QUESTION_MAX_ITEMS } from '../contracts/questions.js';
import { searchUsage, updateSearchBudget } from '../capabilities/web.js';
import { SEARCH_DAILY_MAX } from '../contracts/search.js';
import { SEARCH_KEY_MAX } from '../connectors/web-search.js';
import { RESOURCE_INPUT_CHARACTERS } from '../connectors/framework/contract.js';
import { MAX_GRANTED_RESOURCES, SETTING_CHARACTERS } from '../connectors/framework/service.js';
import { MAIL_MAILBOX_CHARACTERS } from '../connectors/plugins/imap/read-tools.js';
import { MAIL_TRIGGER_FILTER_CHARACTERS, MAIL_TRIGGER_SOURCE } from '../routines/mail-trigger.js';
import { permissionOverview } from '../bots/permissions.js';
import { hostname } from 'node:os';
import { readComputerSettings, updateComputerSettings } from '../computer/settings.js';
import type { CommandDecision } from '../computer/capability.js';
import {
  CLIENT_PERMISSIONS,
  FAILURE_REASONS,
  type ClientPermission,
  type FailureReason,
} from '../notifications/service.js';

const API_KEY_MAX_LENGTH = 4096;

/** What actually serves `web_search` right now; the settings and details views show this, not a guess. */
async function searchStatus(app: Application) {
  const provider = app.searchProvider;
  if (!provider || provider.available?.() === false) return { state: 'unavailable' as const };
  if (!app.searchChain) return { state: 'available' as const, provider: provider.id };
  const active = await app.searchChain.active();
  const lastOutcome = app.searchChain.lastOutcome();
  const failing = app.searchChain.failing();
  return {
    state: 'available' as const,
    ...active,
    ...(lastOutcome ? { lastOutcome } : {}),
    ...(failing.length ? { failing } : {}),
  };
}

async function searchState(app: Application) {
  const active = app.searchChain ? await app.searchChain.active() : null;
  return {
    ...app.webSearch.describe(),
    active,
    lastOutcome: app.searchChain?.lastOutcome() ?? null,
    failing: app.searchChain?.failing() ?? [],
  };
}
const CALLBACK_URL_MAX_LENGTH = 8000;
const LOGIN_BODY_SCHEMA = {
  type: 'object',
  required: ['type'],
  additionalProperties: false,
  properties: { type: { type: 'string', enum: ['oauth'] } },
};
const CALLBACK_BODY_SCHEMA = {
  type: 'object',
  required: ['callbackUrl'],
  additionalProperties: false,
  properties: { callbackUrl: { type: 'string', maxLength: CALLBACK_URL_MAX_LENGTH } },
};
const API_KEY_BODY_SCHEMA = {
  type: 'object',
  required: ['key'],
  additionalProperties: false,
  properties: {
    key: { type: 'string', minLength: 1, maxLength: API_KEY_MAX_LENGTH, pattern: '\\S' },
    verify: { type: 'boolean' },
  },
};
const INVITE_CODE_MAX_LENGTH = 64;
const REDEEM_BODY_SCHEMA = {
  type: 'object',
  required: ['code'],
  additionalProperties: false,
  properties: { code: { type: 'string', minLength: 1, maxLength: INVITE_CODE_MAX_LENGTH, pattern: '\\S' } },
};
const requestId = { type: 'string', minLength: 1, maxLength: 160 };
type MemoryFields = { content: string; when?: string; layer?: MemoryLayer };
const memoryFields = {
  content: { type: 'string', minLength: 1, maxLength: MEMORY_MAX_CHARACTERS },
  when: { type: 'string', maxLength: MEMORY_WHEN_MAX },
  // The service validates the discriminated date fields. Do not silently strip an invalid expiry.
  layer: { type: 'object' },
};
const RECENT_COMMANDS = 5;
const LOCAL_ONLY = '请在这台电脑上操作';
const LOGIN_LOCAL_ONLY = '扫码登录只能在运行 Dailybot 的这台电脑上进行';
const DECISION_BODY_SCHEMA = {
  type: 'object',
  required: ['decision'],
  additionalProperties: false,
  properties: { decision: { type: 'string', enum: ['allow_once', 'always', 'deny', 'never'] } },
};
const NOTIFICATION_ID_MAX_LENGTH = 200;
const NOTIFICATION_ACK_MAX_IDS = 500;
const CLIENT_REPORT_SCHEMA = {
  type: 'object',
  required: ['permission'],
  additionalProperties: false,
  properties: { permission: { type: 'string', enum: CLIENT_PERMISSIONS } },
};
const ACK_SCHEMA = {
  type: 'object',
  required: ['ids', 'result'],
  additionalProperties: false,
  properties: {
    ids: {
      type: 'array',
      minItems: 1,
      maxItems: NOTIFICATION_ACK_MAX_IDS,
      items: { type: 'string', minLength: 1, maxLength: NOTIFICATION_ID_MAX_LENGTH },
    },
    result: { type: 'string', enum: ['sent', 'failed'] },
    reason: { type: 'string', enum: FAILURE_REASONS },
  },
};
type AckBody = { ids: string[]; result: 'sent' | 'failed'; reason?: FailureReason };
const ROUTINE_UNTIL_SCHEMA = { type: 'string', minLength: 10, maxLength: 10 };
const mailFilter = { type: 'string', maxLength: MAIL_TRIGGER_FILTER_CHARACTERS };
const mailTriggerSchema = {
  type: 'object', additionalProperties: false, required: ['source', 'mailbox'], properties: {
    source: { type: 'string', enum: [MAIL_TRIGGER_SOURCE] }, mailbox: { type: 'string', minLength: 1, maxLength: MAIL_MAILBOX_CHARACTERS },
    to: mailFilter, from: mailFilter, subject: mailFilter,
  },
};
const routineSourceSchema = {
  type: 'object', additionalProperties: false, required: ['taskId', 'materials', 'title'],
  properties: {
    taskId: { type: 'string', minLength: 1, maxLength: 160 },
    materials: { type: 'string', enum: ['snapshot', 'latest'] },
    title: { type: 'string', minLength: 1, maxLength: 60 },
  },
};
// Tasks leave the host without their frozen history (no client reads it, and it may quote a recalled message);
// a task whose message was recalled also leaves without its request text.
// The frozen group record is what the model read; like history it stays in the task and is never handed out again, so
// a message recalled later does not come back through an older task.
function presentTask({ groupTranscript: _read, manualIssueNumber: _issue, historyIds: _ids, ...source }: TaskRecord): TaskRecord {
  // The client needs reference identity for Stage updates, never the frozen model-only body or title.
  const task = source.pageReference
    ? { ...source, pageReference: { ...source.pageReference, content: '', title: '' } }
    : source;
  if (!task.messageRecalledAt) return { ...task, history: [] };
  // A recalled answer, and the memo a hand-off carried, are the user's words too; they go with the prompt.
  const { userAnswers: _recalled, sharedMaterial: _material, ...rest } = task;
  return { ...rest, history: [], prompt: '' };
}

/**
 * A task as the chat lists it. Every update event reloads the chat, and frozen note text made a 100-task chat about
 * 1.5 MB per reload; the chat only needs note titles until a snapshot is opened, and never the model-only contexts.
 */
function presentChatTask(task: TaskRecord): TaskRecord {
  const {
    sourceContext: _s, summarySnapshot: _m, routineContext: _r, delegationContext: _d, memoryContext: _c, goalContext: _gc,
    goalsOmitted: _go, previousRun: _p,
    skillSnapshot: _k, groupTranscript: _g, mailSnapshot: _ml, sharedMaterial: _sm, ...rest
  } = presentTask(task);
  return {
    ...rest,
    libraryContext: rest.libraryContext?.map(note => ({ ...note, content: '', omitted: true as const })),
    // The hash only lets the library tools verify the frozen version; the chat never reads it.
    librarySnapshot: rest.librarySnapshot?.map(({ contentHash: _h, ...note }) => note),
    // The bubble shows an excerpt of the quote; the whole text stays on GET /api/tasks/:id and in the work record.
    ...(rest.quote ? { quote: { ...rest.quote, content: rest.quote.content.slice(0, QUOTE_LISTING_CHARACTERS) } } : {}),
  };
}

/** Resolves dist/web from this module's own location, so the host works from any payload directory and working directory. */
export function webRootFor(moduleUrl: string): string {
  const moduleDir = dirname(fileURLToPath(moduleUrl));
  const compiled = basename(resolve(moduleDir, '..')) === 'server';
  return compiled ? resolve(moduleDir, '..', '..', 'web') : resolve(moduleDir, '..', '..', 'dist', 'web');
}

export async function createHttpServer(app: Application, deviceOptions?: DeviceOptions) {
  const server = Fastify({ logger: false, bodyLimit: 100000, ajv: { customOptions: { coerceTypes: false } } });
  const devices = new DeviceAccess(deviceOptions);
  server.addHook('onRequest', async request => devices.check(request));
  server.setErrorHandler((error, _request, reply) => {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      reply.code(413).send({ error: '文件超过 8 MiB，请拆分后再导入' });
      return;
    }
    const status = error instanceof AppError ? error.statusCode : error.validation ? 400 : 500;
    // AppError messages are written for users; any other server failure may carry internals and stays generic.
    const readable = error instanceof AppError || status < 500;
    const code = error instanceof AppError && error.code ? error.code : undefined;
    reply.code(status).send({
      error: readable ? error.message : '服务暂时无法处理请求，请重试',
      ...(code ? { code } : {}),
    });
  });
  server.get('/api/devices/status', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const paired = devices.paired(request);
    return {
      requiresPairing: devices.lan, paired, localAuthorization: devices.local(request), computer: devices.computer(),
      // A paired client reads this before its initial snapshots. Do not replay an entire workspace on every open.
      ...(paired ? { eventCursor: app.store.latestEventSeq() } : {}),
    };
  });
  server.post('/api/devices/invite', async (request, reply) => devices.invite(request, reply));
  // Settings and decisions change what runs on this Mac, so only a page served to this Mac may send them.
  const thisMac = (request: FastifyRequest) => {
    if (!devices.local(request)) throw new AppError(LOCAL_ONLY, 403);
  };
  server.get('/api/computer', async request => ({
    hostname: hostname(),
    ...readComputerSettings(app.store),
    local: devices.local(request),
    ...app.computer.status(),
    recent: app.computer.commands.recent(RECENT_COMMANDS),
  }));
  server.put('/api/computer/settings', async request => {
    thisMac(request);
    return updateComputerSettings(app.store, request.body);
  });
  server.get<{ Params: { id: string } }>('/api/computer/commands/:id', async request => {
    const run = app.computer.commands.get(request.params.id);
    if (!run) throw new AppError('命令不存在', 404);
    return run;
  });
  server.post<{ Params: { id: string }; Body: { decision: CommandDecision } }>(
    '/api/computer/commands/:id/decision',
    { schema: { body: DECISION_BODY_SCHEMA } },
    async request => {
      thisMac(request);
      return app.computer.decide(request.params.id, request.body.decision);
    }
  );
  server.post<{ Params: { id: string } }>('/api/computer/commands/:id/stop', async request => {
    thisMac(request);
    return app.computer.stop(request.params.id);
  });
  // Only the Mac client on this computer delivers system notifications; a phone may read and mark results seen.
  server.get('/api/notifications', async () => ({
    ...app.notifications.status(),
    unseen: app.notifications.unseenByBot(),
  }));
  server.put<{ Body: { permission: ClientPermission } }>(
    '/api/notifications/client',
    { schema: { body: CLIENT_REPORT_SCHEMA } },
    async request => {
      thisMac(request);
      return app.notifications.reportClient(request.body.permission);
    }
  );
  server.post('/api/notifications/claim', async request => {
    thisMac(request);
    return { items: app.notifications.claim() };
  });
  server.post<{ Body: AckBody }>('/api/notifications/ack', { schema: { body: ACK_SCHEMA } }, async request => {
    thisMac(request);
    app.notifications.ack(request.body.ids, request.body.result, request.body.reason);
    return { ok: true };
  });
  server.post('/api/notifications/test', async () => app.notifications.createTest());
  server.get('/api/inbox', async () => ({ items: app.notifications.inbox(), upcoming: app.workspace.upcomingPlans() }));
  server.get('/api/pending', async () => ({ items: pendingItems(app.store, app.questions, app.computer.commands) }));
  server.post<{ Params: { id: string } }>('/api/bots/:id/notifications/seen', async request => {
    app.bots.get(request.params.id);
    app.notifications.markSeen(request.params.id);
    return { ok: true };
  });
  server.post<{ Body: { secret: string } }>('/api/devices/pair', { schema: { body: { type: 'object', required: ['secret'], additionalProperties: false, properties: { secret: { type: 'string', minLength: 1, maxLength: 100 } } } } }, async (request, reply) => devices.pair(request, reply, request.body.secret));
  server.get('/api/health', async () => app.hostHealth());
  server.get('/api/status', async () => {
    const modelAvailability = app.models.availability();
    return {
      mode: modelAvailability.mode,
      modelAvailability,
      environment: basename(app.dataDir),
      runtime: 'Pi Durable 1.1.0',
      webSearch: await searchStatus(app),
      ...app.metrics(),
    };
  });
  server.get('/api/models', async () => app.models.status());
  server.put<{ Body: { model: ModelPreference | null } }>('/api/models/preference', {
    schema: { body: {
      type: 'object',
      required: ['model'],
      additionalProperties: false,
      properties: { model: { anyOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['providerId', 'modelId'],
          additionalProperties: false,
          properties: { providerId: { type: 'string', minLength: 1 }, modelId: { type: 'string', minLength: 1 } },
        },
      ] } },
    } },
  }, async request => app.models.updateModelPreference(request.body.model));
  server.post<{
    Body: {
      dailyLiveRequests: number;
      perTaskRequests: number;
      maxConcurrentRequests?: number;
    };
  }>(
    '/api/models/budget',
    {
      schema: {
        body: {
          type: 'object',
          required: ['dailyLiveRequests', 'perTaskRequests'],
          additionalProperties: false,
          properties: {
            dailyLiveRequests: {
              type: 'integer',
              minimum: 0,
              maximum: 100000,
            },
            perTaskRequests: {
              type: 'integer',
              minimum: 1,
              maximum: 1000,
            },
            maxConcurrentRequests: {
              type: 'integer',
              minimum: 1,
              maximum: 8,
            },
          },
        },
      },
    },
    async request => app.models.updateBudget(request.body)
  );
  server.post<{
    Body: { autoSummary: boolean };
  }>(
    '/api/models/context',
    {
      schema: {
        body: {
          type: 'object',
          required: ['autoSummary'],
          additionalProperties: false,
          properties: {
            autoSummary: { type: 'boolean' },
          },
        },
      },
    },
    async request => app.models.updateContext(request.body)
  );
  server.post<{ Body: { baseUrl: string; key?: string } }>(
    '/api/models/magpie',
    { schema: { body: {
      type: 'object', required: ['baseUrl'], additionalProperties: false,
      properties: { baseUrl: { type: 'string', maxLength: 200 }, key: { type: 'string', maxLength: 4096 } },
    } } },
    async (request, reply) => {
      thisMac(request);
      const controller = new AbortController();
      const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
      request.raw.once('aborted', abort);
      reply.raw.once('close', abort);
      try {
        return await app.models.connectMagpie(request.body.baseUrl, request.body.key, controller.signal);
      } finally {
        request.raw.removeListener('aborted', abort);
        reply.raw.removeListener('close', abort);
      }
    },
  );
  server.post('/api/models/magpie/refresh', async request => {
    thisMac(request);
    return app.models.refreshMagpie();
  });
  const connection = '/api/models/connections/:providerId';
  type ProviderParams = { Params: { providerId: string } };
  server.post<ProviderParams & { Body: { type: 'oauth' } }>(
    `${connection}/login`,
    { schema: { body: LOGIN_BODY_SCHEMA } },
    async request => app.models.beginLogin(request.params.providerId)
  );
  server.post<ProviderParams>(`${connection}/login/cancel`, async request => app.models.cancelLogin(request.params.providerId));
  server.post<ProviderParams & { Body: { callbackUrl: string } }>(
    `${connection}/login/callback`,
    { schema: { body: CALLBACK_BODY_SCHEMA } },
    async request => {
      app.models.manualCallback(request.params.providerId, request.body.callbackUrl);
      return { accepted: true };
    }
  );
  server.post<ProviderParams & { Body: { key: string; verify?: boolean } }>(
    `${connection}/api-key`,
    { schema: { body: API_KEY_BODY_SCHEMA } },
    async (request, reply) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      const onClose = () => {
        if (!reply.raw.writableEnded) abort();
      };
      request.raw.once('aborted', abort);
      reply.raw.once('close', onClose);
      try {
        return await app.models.saveApiKey(request.params.providerId, request.body.key, {
          verify: request.body.verify,
          signal: controller.signal,
        });
      } catch (error) {
        if (!(error instanceof ApiKeyVerificationError)) throw error;
        return reply.code(error.statusCode).send({
          error: error.message, kind: error.kind,
          ...(error.upstreamStatus !== undefined ? { status: error.upstreamStatus } : {}),
        });
      } finally {
        request.raw.removeListener('aborted', abort);
        reply.raw.removeListener('close', onClose);
      }
    },
  );
  server.delete<ProviderParams>(connection, async request => app.models.disconnect(request.params.providerId));
  server.post<{ Body: { code: string } }>(
    '/api/models/free/redeem',
    { schema: { body: REDEEM_BODY_SCHEMA } },
    async request => app.models.redeemFree(request.body.code.trim())
  );
  server.post<{ Body: { code: string } }>('/api/models/enterprise', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['code'],
      properties: { code: { type: 'string', minLength: 1, maxLength: ENTERPRISE_CODE_MAX } },
    } },
  }, async (request, reply) => {
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.once('aborted', abort);
    reply.raw.once('close', abort);
    try {
      return await app.models.activateEnterprise(request.body.code, controller.signal);
    } finally {
      request.raw.removeListener('aborted', abort);
      reply.raw.removeListener('close', abort);
    }
  });
  server.delete('/api/models/enterprise', async () => app.models.disconnectEnterprise());
  server.get('/api/models/enterprise/usage', async () => app.models.enterpriseUsage());
  server.get('/api/models/free/usage', async () => app.models.freeUsage());
  server.delete('/api/models/free', async () => app.models.disconnectFree());
  server.get('/api/templates', async () => templates);
  server.get('/api/bots', async () => ({
    bots: app.bots.list(),
    activity: app.store.botActivity(),
    unseen: app.notifications.unseenByBot(),
  }));
  server.post<{ Body: CreateBotInput & { requestId: string } }>('/api/bots', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['requestId'], properties: {
      requestId,
      name: { type: 'string', maxLength: 60 },
      purpose: { type: 'string', maxLength: BOT_PURPOSE_MAX },
      templateId: { type: 'string' },
    },
  } } }, async (request, reply) => reply.code(201).send(app.bots.create(request.body, request.body.requestId)));
  server.get<{ Params: { id: string }; Querystring: { taskId: string | string[] } }>('/api/bots/:id/steps', {
    schema: { querystring: {
      type: 'object', required: ['taskId'], additionalProperties: false,
      properties: { taskId: { anyOf: [requestId, { type: 'array', minItems: 1, maxItems: CHAT_PAGE, items: requestId }] } },
    } },
  }, async request => {
    const { taskId } = request.query;
    app.bots.get(request.params.id);
    return { steps: app.store.chatSteps(request.params.id, Array.isArray(taskId) ? taskId : [taskId]) };
  });
  server.get<{
    Params: { id: string };
    Querystring: { limit?: string };
  }>('/api/bots/:id/chat', async request => {
    const botId = request.params.id;
    let limit = CHAT_PAGE;
    if (request.query.limit !== undefined) {
      const parsed = Number(request.query.limit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > CHAT_PAGE_MAX) {
        throw new AppError(`limit 必须是 1 到 ${CHAT_PAGE_MAX} 之间的整数`, 400);
      }
      limit = parsed;
    }
    const bot = app.bots.get(botId);
    const paged = app.tasks.chatPage(botId, limit + 1);
    const hasMore = paged.length > limit;
    const messages = hasMore ? paged.slice(paged.length - limit) : paged;

    const messageTaskIds = new Set(messages.flatMap(m => (m.taskId ? [m.taskId] : [])));
    // A group message is the host's task too, but it lives in the group's conversation.
    const activeTasks = app.tasks.active().filter(t => t.botId === botId && !t.groupId);
    for (const task of activeTasks) messageTaskIds.delete(task.taskId);
    const tasks = [...activeTasks, ...app.tasks.getMany([...messageTaskIds], 'ignore')];
    // A real re-answer has no duplicate user message; include its durable state even when it failed without a reply.
    const retryIds = new Set(tasks.flatMap(task => task.simulationRetryTaskId ? [task.simulationRetryTaskId] : []));
    for (const task of tasks) retryIds.delete(task.taskId);
    tasks.push(...app.tasks.getMany([...retryIds]));
    const delegatedTasks = app.tasks.childrenFor(tasks);
    // Cards the host made in a group are shown in that group.
    const cards = app.proposals.listForBot(botId);
    const inGroups = app.store.idsWithGroup('task', [...new Set(cards.map(card => card.taskId))]);
    const proposals = cards.filter(card => !inGroups.has(card.taskId));
    const questions = app.questions.listForBot(botId);
    const byId = new Map([...tasks, ...delegatedTasks].map(t => [t.taskId, t]));
    const taskIds = [...byId.keys()];
    const commands = app.computer.commands.listForTasks(taskIds);
    return {
      bot,
      messages,
      tasks: tasks.map(presentChatTask),
      delegatedTasks: delegationReports(app.store, tasks, delegatedTasks, presentChatTask),
      proposals,
      questions,
      commands,
      pages: app.deliverables.forTasks(taskIds).filter(page => {
        const task = byId.get(page.taskId);
        if (!task || (!page.page && page.excluded !== false) || task.groupId) return false;
        if (task.parentTaskId && app.tasks.get(task.parentTaskId).botId !== botId) return false;
        try { app.pages.readBody(page.id); return true; } catch (error) {
          if (error instanceof AppError) return false;
          throw error;
        }
      }),
      hasMore,
    };
  });
  registerGroupRoutes(server, app, { task: presentTask, chatTask: presentChatTask });
  server.post<{ Params: { id: string }; Body: { requestId: string; editedText?: string } }>(
    '/api/proposals/:id/confirm',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['requestId'],
          // The edit's length is checked against the write tool's own limit when the card is claimed.
          properties: { requestId, editedText: { type: 'string' } },
        },
      },
    },
    async request => {
      const { requestId: confirmRequest, editedText } = request.body;
      const proposal = app.proposals.get(request.params.id);
      if (proposal.tool === 'connector_write') {
        return app.externalActions.confirm(request.params.id, confirmRequest, editedText);
      }
      if (editedText !== undefined) throw new AppError('只有发送到外部应用的确认卡可以修改正文', 400);
      return app.proposals.confirm(request.params.id, confirmRequest);
    }
  );
  server.post<{ Params: { id: string } }>('/api/external-actions/:id/reconcile', async request =>
    app.externalActions.reconcile(request.params.id));
  // Local paths (the state directory) are only shown to this computer's own Settings.
  server.get('/api/connectors', async request => ({ connectors: app.connectors.catalog(devices.local(request)) }));
  // Read the current account and this assistant's grants together. No provider access until the picker opens.
  server.get<{ Params: { id: string } }>('/api/bots/:id/connectors', async request => {
    const { id } = request.params;
    app.bots.get(id);
    const connectors = app.connectors.catalog(devices.local(request));
    const grants = Object.fromEntries(connectors.filter(entry => entry.install).map(entry =>
      [entry.id, app.connectors.grantView(id, entry.id)]));
    return { connectors, grants, ...(app.guestReaderAvailable && devices.local(request) ? { guestReader: true } : {}) };
  });
  server.get('/api/search', async () => ({ ...(await searchState(app)), usage: searchUsage(app.store) }));
  server.put<{ Body: { dailyLimit: number } }>('/api/search/budget', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['dailyLimit'],
      properties: { dailyLimit: { type: 'integer', minimum: 0, maximum: SEARCH_DAILY_MAX } },
    } },
  }, async request => {
    updateSearchBudget(app.store, request.body);
    return { ...(await searchState(app)), usage: searchUsage(app.store) };
  });
  server.put<{ Body: { provider: string; key: string } }>('/api/search', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['provider', 'key'],
      properties: { provider: { type: 'string', maxLength: 40 }, key: { type: 'string', minLength: 1, maxLength: SEARCH_KEY_MAX } },
    } },
  }, async request => {
    // Like connector tokens, a search key is typed on the host itself, never sent from a paired phone.
    if (!devices.local(request)) throw new AppError('请在运行 Dailybot 的这台电脑上填写密钥', 403);
    await app.webSearch.connect(request.body.provider, request.body.key);
    return { ...(await searchState(app)), usage: searchUsage(app.store) };
  });
  server.delete('/api/search', async () => {
    await app.webSearch.disconnect();
    return { ...(await searchState(app)), usage: searchUsage(app.store) };
  });
  const connectionFields = { type: 'object', additionalProperties: { type: 'string', maxLength: SETTING_CHARACTERS }, maxProperties: 10 };
  server.post<{ Params: { id: string }; Body: { fields: Record<string, string> } }>('/api/connectors/:id/install', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['fields'],
      properties: { fields: connectionFields },
    } },
  }, async request => {
    // A token is typed on the host itself, never sent from a paired phone or another computer.
    if (!devices.local(request)) throw new AppError('请在运行 Dailybot 的这台电脑上填写令牌', 403);
    return { account: await app.connectors.install(request.params.id, request.body.fields) };
  });
  // A QR login runs a program on this computer and shows a code that signs it in: only this computer may start,
  // watch or cancel it, and the QR is never sent anywhere else.
  server.post<{ Params: { id: string }; Body: { fields: Record<string, string>; installOfficialCli?: boolean } }>(
    '/api/connectors/:id/login',
    { schema: { body: {
      type: 'object', additionalProperties: false, required: ['fields'],
      properties: { fields: connectionFields, installOfficialCli: { type: 'boolean' } },
    } } },
    async request => {
      if (!devices.local(request)) throw new AppError(LOGIN_LOCAL_ONLY, 403);
      return app.connectors.startLogin(request.params.id, request.body.fields, request.body.installOfficialCli);
    },
  );
  server.get<{ Params: { id: string } }>('/api/connectors/:id/login', async request => {
    if (!devices.local(request)) throw new AppError(LOGIN_LOCAL_ONLY, 403);
    return app.connectors.readLogin(request.params.id);
  });
  server.get<{ Params: { id: string } }>('/api/connectors/:id/login/qr', async (request, reply) => {
    if (!devices.local(request)) throw new AppError(LOGIN_LOCAL_ONLY, 403);
    const image = app.connectors.loginQr(request.params.id);
    if (!image) throw new AppError('还没有二维码', 404);
    return reply
      .header('content-type', 'image/png')
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'")
      .send(image);
  });
  server.delete<{ Params: { id: string } }>('/api/connectors/:id/login', async request => {
    if (!devices.local(request)) throw new AppError(LOGIN_LOCAL_ONLY, 403);
    return app.connectors.cancelLogin(request.params.id);
  });
  server.delete<{ Params: { id: string } }>('/api/connectors/:id', async request => {
    await app.connectors.uninstall(request.params.id);
    return { ok: true };
  });
  const expectedConnectionRevision = { type: 'integer', minimum: 0 };
  const issueWatchSchema = {
    type: 'object', additionalProperties: false, required: ['number'],
    properties: { number: { type: 'string', pattern: GITEE_ISSUE_NUMBER.source } },
  };
  const appSourceSchema = {
    type: 'object', additionalProperties: false, required: ['connectorId', 'resource', 'revision'],
    properties: {
      connectorId: { type: 'string', minLength: 1, maxLength: APP_ID_LIMIT },
      resource: { type: 'string', minLength: 1, maxLength: APP_RESOURCE_LIMIT },
      revision: expectedConnectionRevision,
    },
  };
  type ConnectionVersion = { expectedConnectionRevision?: number };
  server.post<{ Params: { id: string }; Body: AppSource }>('/api/bots/:id/connectors/read-check', {
    schema: { body: appSourceSchema },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.once('aborted', abort);
    reply.raw.once('close', abort);
    try {
      return await checkAppRead(app, request.params.id, request.body, controller.signal);
    } finally {
      request.raw.removeListener('aborted', abort);
      reply.raw.removeListener('close', abort);
    }
  });
  type ResourcePageQuery = { page?: string; revision?: string };
  server.get<{ Params: { id: string }; Querystring: ResourcePageQuery }>('/api/connectors/:id/resources', async request => {
    const page = Math.max(1, Math.min(100, Number(request.query.page ?? '1') || 1));
    const revision = request.query.revision;
    return app.connectors.resources(request.params.id, page, revision === undefined ? undefined : Number(revision));
  });
  // POST so a pasted link stays out of URLs and logs; it only reads.
  server.post<{ Params: { id: string }; Body: { input: string } & ConnectionVersion }>('/api/connectors/:id/resources/check', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['input'],
      properties: { input: { type: 'string', minLength: 1, maxLength: RESOURCE_INPUT_CHARACTERS }, expectedConnectionRevision },
    } },
  }, async request => ({
    resource: await app.connectors.checkResource(request.params.id, request.body.input, request.body.expectedConnectionRevision),
  }));
  server.get<{ Params: { id: string; connectorId: string } }>('/api/bots/:id/connectors/:connectorId', async request => {
    app.bots.get(request.params.id);
    return app.connectors.grantView(request.params.id, request.params.connectorId);
  });
  const grantList = {
    type: 'array', maxItems: MAX_GRANTED_RESOURCES, items: { type: 'string', minLength: 3, maxLength: APP_RESOURCE_LIMIT },
  };
  server.put<{ Params: { id: string; connectorId: string }; Body: { resources: string[]; expected?: string[] } & ConnectionVersion }>(
    '/api/bots/:id/connectors/:connectorId',
    { schema: { body: {
      type: 'object', additionalProperties: false, required: ['resources'],
      // expected: the grant the caller last saw (Settings → 权限 sends it); a different current grant is a 409.
      properties: { resources: grantList, expected: grantList, expectedConnectionRevision },
    } } },
    async request => {
      const { id, connectorId } = request.params;
      app.bots.get(id);
      const { resources, expected, expectedConnectionRevision } = request.body;
      await app.connectors.setGrant(id, connectorId, resources, expected, expectedConnectionRevision);
      return app.connectors.grantView(id, connectorId);
    }
  );
  server.get('/api/permissions', async request =>
    permissionOverview(app, { execution: readComputerSettings(app.store).execution, local: devices.local(request) }));
  server.post<{
    Params: { id: string };
    Body: { answers: Record<string, string>; expectedRevision: number; requestId: string };
  }>('/api/questions/:id/answer', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['answers', 'expectedRevision', 'requestId'],
    properties: {
      answers: {
        type: 'object',
        additionalProperties: { type: 'string', maxLength: QUESTION_ANSWER_MAX },
        maxProperties: QUESTION_MAX_ITEMS,
      },
      expectedRevision: { type: 'integer', minimum: 1 },
      requestId,
    },
  } } }, async (request, reply) => {
    const { question, task } = app.questions.answer(request.params.id, request.body);
    return reply.code(202).send({ question, task: presentTask(task) });
  });
  server.post<{ Params: { id: string }; Body: { expectedRevision: number } }>('/api/questions/:id/dismiss', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['expectedRevision'],
      properties: { expectedRevision: { type: 'integer', minimum: 1 } },
    } },
  }, async request => app.questions.dismiss(request.params.id, request.body.expectedRevision));
  server.post<{ Params: { id: string } }>(
    '/api/proposals/:id/dismiss',
    async request => app.proposals.dismiss(request.params.id)
  );
  server.get<{ Params: { id: string } }>('/api/bots/:id/details', {
    schema: { response: { 200: {
      type: 'object', additionalProperties: true, required: ['responsibility'],
      properties: { responsibility: BOT_RESPONSIBILITY_SCHEMA },
    } } },
  }, async request => {
    const botId = request.params.id;
    const details = app.workspace.details(botId, { ...devices.computer(), environment: basename(app.dataDir) });
    const results = app.deliverables.forBot(botId);
    const deliveries = app.notifications.deliveriesForBot(botId);
    const deliverables = results.filter(page => {
      if (!page.page) return true;
      const source = app.tasks.get(page.taskId);
      if (source.parentTaskId && !source.groupId) return false;
      try { app.pages.readBody(page.id); return true; } catch (error) {
        if (error instanceof AppError) return false;
        throw error;
      }
    });
    return {
      ...details, responsibility: botResponsibility(app, botId, results, deliveries),
      deliverables, memories: app.memory.list(botId), deliveries,
    };
  });
  server.post<{
    Params: { id: string };
    Body: MemoryFields & { requestId: string };
  }>('/api/bots/:id/memories', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['content', 'requestId'],
    properties: {
      ...memoryFields,
      requestId,
    },
  } } }, async (request, reply) => reply.code(201).send(app.memory.add(request.params.id, request.body)));
  server.patch<{
    Params: { id: string; memoryId: string };
    Body: MemoryFields & { expectedRevision: number };
  }>('/api/bots/:id/memories/:memoryId', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['expectedRevision', 'content'],
      properties: {
        expectedRevision: { type: 'integer', minimum: 1 },
        ...memoryFields,
      },
    } },
  }, async request => {
    const { expectedRevision, content, when, layer } = request.body;
    return app.memory.update(request.params.id, request.params.memoryId, expectedRevision, content, when, layer);
  });
  server.delete<{ Params: { id: string; memoryId: string } }>('/api/bots/:id/memories/:memoryId', async request =>
    app.memory.remove(request.params.id, request.params.memoryId));
  // Goals (R7-01): made only from a confirmed card; the user pauses, resumes, completes or ends them with their revision.
  server.get('/api/goals', async () => ({ goals: app.goals.listShown() }));
  server.get<{ Params: { id: string } }>('/api/goals/:id/progress', async request => app.goals.progress(request.params.id));
  server.post<{ Params: { id: string }; Body: { action: GoalAction; expectedRevision: number } }>('/api/goals/:id/actions', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['action', 'expectedRevision'],
      properties: { action: { type: 'string', enum: [...GOAL_ACTIONS] }, expectedRevision: { type: 'integer', minimum: 1 } },
    } },
  }, async request => app.goals.act(request.params.id, request.body.expectedRevision, request.body.action));
  type GoalLink = { routineId: string; linked: boolean; expectedRevision: number };
  server.post<{ Params: { id: string }; Body: GoalLink }>('/api/goals/:id/routines', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['routineId', 'linked', 'expectedRevision'],
      properties: {
        routineId: { type: 'string', minLength: 1, maxLength: 160 },
        linked: { type: 'boolean' },
        expectedRevision: { type: 'integer', minimum: 1 },
      },
    } },
  }, async request => app.goals.link(request.params.id, request.body.expectedRevision, request.body.routineId, request.body.linked));
  // Memories every assistant uses (R4-01); only the user writes them, here, and each task freezes them like its own.
  server.get('/api/memories', async () => ({ memories: app.memory.listShared() }));
  server.post<{ Body: MemoryFields & { requestId: string } }>('/api/memories', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['content', 'requestId'],
    properties: {
      ...memoryFields,
      requestId,
    },
  } } }, async (request, reply) => reply.code(201).send(app.memory.addShared(request.body)));
  server.patch<{ Params: { memoryId: string }; Body: MemoryFields & { expectedRevision: number } }>(
    '/api/memories/:memoryId',
    { schema: { body: {
      type: 'object', additionalProperties: false, required: ['expectedRevision', 'content'],
      properties: {
        expectedRevision: { type: 'integer', minimum: 1 },
        ...memoryFields,
      },
    } } },
    async request => {
      const { expectedRevision, content, when, layer } = request.body;
      return app.memory.updateShared(request.params.memoryId, expectedRevision, content, when, layer);
    },
  );
  server.delete<{ Params: { memoryId: string } }>('/api/memories/:memoryId', async request =>
    app.memory.removeShared(request.params.memoryId));
  const skillFields = {
    name: { type: 'string', minLength: 1, maxLength: SKILL_NAME_MAX },
    whenToUse: { type: 'string', minLength: 1, maxLength: SKILL_WHEN_MAX },
    body: { type: 'string', minLength: 1, maxLength: SKILL_BODY_MAX },
    forHandoffs: { type: 'boolean' },
  };
  server.get('/api/skills', async () => ({ skills: app.skills.list() }));
  server.post<{ Body: SkillInput & { requestId: string } }>('/api/skills', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['name', 'whenToUse', 'body', 'requestId'],
    properties: { ...skillFields, requestId },
  } } }, async (request, reply) => reply.code(201).send(app.skills.create(request.body)));
  server.patch<{ Params: { id: string }; Body: SkillInput & { expectedRevision: number } }>('/api/skills/:id', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['name', 'whenToUse', 'body', 'expectedRevision'],
    properties: { ...skillFields, expectedRevision: { type: 'integer', minimum: 1 } },
  } } }, async request => {
    const { expectedRevision, ...input } = request.body;
    return app.skills.update(request.params.id, input, expectedRevision);
  });
  server.post<{ Params: { id: string }; Body: { expectedRevision: number } }>('/api/skills/:id/archive', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['expectedRevision'],
    properties: { expectedRevision: { type: 'integer', minimum: 1 } },
  } } }, async request => app.skills.archive(request.params.id, request.body.expectedRevision));
  server.get<{ Params: { id: string } }>('/api/skills/:id/revisions', async request => ({
    revisions: app.skills.revisions(request.params.id),
  }));
  server.post<{ Params: { id: string }; Body: { revision: number; expectedRevision: number } }>('/api/skills/:id/restore', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['revision', 'expectedRevision'],
      properties: { revision: { type: 'integer', minimum: 1 }, expectedRevision: { type: 'integer', minimum: 1 } },
    } },
  }, async request => app.skills.restore(request.params.id, request.body.revision, request.body.expectedRevision));
  server.get<{ Params: { id: string } }>('/api/bots/:id/skills', async request => app.skills.forBot(request.params.id));
  type EnableSkills = { skillIds: string[]; expectedRevision: number; reviewedSkill?: { skillId: string; revision: number } };
  server.put<{ Params: { id: string }; Body: EnableSkills }>('/api/bots/:id/skills', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['skillIds', 'expectedRevision'],
      properties: {
        skillIds: { type: 'array', maxItems: BOT_SKILLS_MAX, items: { type: 'string', minLength: 1, maxLength: SKILL_ID_MAX } },
        expectedRevision: { type: 'integer', minimum: 0 },
        reviewedSkill: {
          type: 'object', additionalProperties: false, required: ['skillId', 'revision'],
          properties: {
            skillId: { type: 'string', minLength: 1, maxLength: SKILL_ID_MAX },
            revision: { type: 'integer', minimum: 1 },
          },
        },
      },
    } },
  }, async request => {
    const { skillIds, expectedRevision, reviewedSkill } = request.body;
    return app.skills.setForBot(request.params.id, skillIds, expectedRevision, reviewedSkill);
  });
  const workspaceOwner = () => app.bots.list().find(bot => bot.isMain)?.ownerId;
  const ownedTask = (id: string, owner = workspaceOwner()) => {
    const task = app.tasks.get(id);
    if (task.botSnapshot.ownerId !== owner) throw new AppError('成果不属于当前工作区', 403);
    return task;
  };
  registerMeetingEvidence(server, app, ownedTask);
  const practices = new ResultPracticeService(app.store, app.proposals, app.skills);
  server.get('/api/deliverables/weekly', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return practices.weekly(workspaceOwner());
  });
  const practice = (id: string, change?: PracticeChange) => {
    const result = app.deliverables.get(id);
    if (!result) throw new AppError('成果不存在', 404);
    return practices.practice(result, ownedTask(result.taskId), change);
  };
  server.get<{ Params: { id: string } }>('/api/deliverables/:id/practice', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return practice(request.params.id);
  });
  server.post<{ Params: { id: string }; Body: PracticeChange }>('/api/deliverables/:id/practice', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['action', 'version'],
      properties: { action: { type: 'string', enum: PRACTICE_ACTIONS }, version: { type: 'integer', minimum: 1 } },
    } },
  }, async request => practice(request.params.id, request.body));
  // The owner is read once per request: a list checks every candidate result against it.
  const visibleDeliverable = (owner: string | undefined, facts?: Map<string, PageFacts>) => (deliverable: Deliverable) => {
    try {
      const task = ownedTask(deliverable.taskId, owner);
      if (task.botId !== deliverable.botId || task.groupId !== deliverable.groupId || task.messageRecalledAt) return false;
      if (deliverable.page || deliverable.excluded === false) app.pages.readBody(deliverable.id);
      facts?.set(deliverable.id, pageFacts(deliverable, task));
      return true;
    } catch (error) {
      if (error instanceof AppError && [403, 404, 409].includes(error.statusCode)) return false;
      throw error;
    }
  };
  server.get<{ Querystring: {
    q?: string; botId?: string; from?: string; to?: string; selection?: DeliverableSelection;
  } }>('/api/deliverables', {
    schema: { querystring: {
      type: 'object', additionalProperties: false,
      properties: {
        q: { type: 'string', maxLength: 100 }, botId: { type: 'string', minLength: 1, maxLength: 160 },
        from: { type: 'string', maxLength: 10 }, to: { type: 'string', maxLength: 10 },
        selection: { type: 'string', enum: DELIVERABLE_SELECTIONS },
      },
    } },
  }, async request => {
    const names = new Map(app.bots.list().map(bot => [bot.botId, bot.name]));
    const groupNames = new Map(app.groups.list().map(group => [group.groupId, group.name]));
    const facts = new Map<string, PageFacts>();
    const visible = visibleDeliverable(workspaceOwner(), facts);
    const deliverables = app.deliverables.list(request.query.q, names, request.query, visible, groupNames);
    return { deliverables: deliverables.map(d => ({
      ...d, facts: facts.get(d.id), botName: names.get(d.botId) ?? '已删除的助手',
      ...(d.groupId ? { groupName: groupNames.get(d.groupId) ?? '群聊' } : {}),
    })) };
  });
  server.get<{ Params: { id: string } }>('/api/pages/:id', async request => {
    const detail = app.pages.read(request.params.id);
    const task = ownedTask(detail.deliverable.taskId);
    if (canCheckMeeting(task, detail.content)) detail.meetingEvidence = true;
    if (detail.appSource) {
      const steps = app.store.chatSteps(task.botId, [task.taskId]).filter(step => step.appRead);
      if (steps.length) return { ...detail, appReadSteps: steps };
    }
    return detail;
  });
  server.get<{ Params: { id: string }; Querystring: { format?: string } }>('/api/pages/:id/download', async (request, reply) => {
    const detail = app.pages.read(request.params.id);
    const task = ownedTask(detail.deliverable.taskId);
    const format = request.query.format ?? 'md';
    if (format !== 'md' && format !== 'html') throw new AppError('导出格式仅支持 Markdown 或 HTML');
    const markdown = deliverableDownload(task, detail.deliverable.version, detail.deliverable);
    const fileName = format === 'md' ? markdown.fileName : markdown.fileName.replace(/\.md$/u, '.html');
    return reply.header('content-disposition', attachment(fileName)).header('cache-control', 'no-store')
      .type(format === 'md' ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8')
      .send(format === 'md' ? markdown.content : pageHtml(detail));
  });
  server.get<{ Params: { id: string } }>('/api/deliverables/:id', async request => {
    const deliverable = app.deliverables.get(request.params.id);
    if (!deliverable) throw new AppError('成果不存在', 404);
    const owner = workspaceOwner();
    const task = ownedTask(deliverable.taskId, owner);
    if (task.botId !== deliverable.botId || task.messageRecalledAt) throw new AppError('成果不存在', 404);
    if (deliverable.page || deliverable.excluded === false) app.pages.readBody(deliverable.id);
    return {
      deliverable, facts: pageFacts(deliverable, task), period: app.deliverables.period(task),
      versions: app.deliverables.versions(deliverable.id).filter(visibleDeliverable(owner)),
      response: deliverable.page?.content ?? withDigest(task.response ?? '', task.digest),
    };
  });
  server.post<{ Params: { id: string }; Body: Parameters<Application['workspace']['createFromForm']>[1] }>(
    '/api/bots/:id/routines', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['name', 'prompt', 'requestId'], properties: {
      name: { type: 'string', minLength: 1, maxLength: PLAN_NAME_MAX },
      prompt: { type: 'string', minLength: 1, maxLength: PLAN_PROMPT_MAX },
      intervalMinutes: { type: 'integer', minimum: 5, maximum: 43200 }, schedule:{type:'object'}, requestId,
      source: routineSourceSchema, appSource: appSourceSchema, until: ROUTINE_UNTIL_SCHEMA, notifyOnlyOnChange: { type: 'boolean' },
      issueWatch: issueWatchSchema,
      checkOnSave: { type: 'boolean' },
      saveResults: { type: 'boolean' },
      goal: {
        type: 'object', additionalProperties: false, required: ['goalId', 'expectedRevision'],
        properties: { goalId: { type: 'string', minLength: 1, maxLength: 160 }, expectedRevision: { type: 'integer', minimum: 1 } },
      },
      skillId: { type: 'string', minLength: 1, maxLength: SKILL_ID_MAX }, trigger: mailTriggerSchema,
    },
  } } }, async (request, reply) => reply.code(201).send(await app.workspace.createFromForm(request.params.id, request.body)));
  // Matches the folder's latest mails against the plan's filters; no task, no model request, no saved state.
  server.post<{ Params: { id: string; routineId: string } }>('/api/bots/:id/routines/:routineId/dry-run', async request =>
    app.workspace.dryRunRoutine(request.params.id, request.params.routineId));
  server.post<{ Params: { id: string; routineId: string }; Body: { expectedRevision: number } }>(
    '/api/bots/:id/routines/:routineId/issue-watch/check', { schema: { body: {
      type: 'object', additionalProperties: false, required: ['expectedRevision'],
      properties: { expectedRevision: { type: 'integer', minimum: 1 } },
    } } }, async request => app.workspace.checkIssueNow(request.params.id, request.params.routineId, request.body.expectedRevision)
  );
  server.post<{
    Params: { id: string; routineId: string }; Body: Parameters<Application['workspace']['recoverIssue']>[2];
  }>('/api/bots/:id/routines/:routineId/issue-watch/recover', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['expectedRevision', 'blockId'],
      properties: { expectedRevision: { type: 'integer', minimum: 1 }, blockId: requestId, probeId: requestId, appSource: appSourceSchema },
    } },
  }, async request => app.workspace.recoverIssue(request.params.id, request.params.routineId, request.body));
  server.post<{
    Params: { id: string; routineId: string };
    Body: { requestId: string; expectedRevision?: number };
  }>('/api/bots/:id/routines/:routineId/run', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['requestId'],
      properties: { requestId, expectedRevision: { type: 'integer', minimum: 1 } },
    } },
  }, async (request, reply) => {
    const { requestId, expectedRevision } = request.body;
    const task = app.workspace.runRoutineNow(request.params.id, request.params.routineId, requestId, expectedRevision);
    return reply.code(202).send(presentTask(task));
  });
  server.post<{
    Params: { id: string; routineId: string };
    Body: { paused: boolean; expectedRevision?: number };
  }>('/api/bots/:id/routines/:routineId/state', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['paused'],
      properties: { paused: { type: 'boolean' }, expectedRevision: { type: 'integer', minimum: 1 } },
    } },
  }, async request => {
    const { paused, expectedRevision } = request.body;
    return app.workspace.setRoutine(request.params.id, request.params.routineId, paused, expectedRevision);
  });
  server.patch<{
    Params: { id: string; routineId: string };
    Body: { expectedRevision: number; patch: Parameters<Application['workspace']['updateRoutine']>[2] };
  }>('/api/bots/:id/routines/:routineId', { schema: { body: {
    type: 'object', required: ['expectedRevision', 'patch'], additionalProperties: false, properties: {
      expectedRevision: { type: 'integer', minimum: 1 },
      patch: { type: 'object', additionalProperties: false, properties: {
        name: { type: 'string', minLength: 1, maxLength: PLAN_NAME_MAX },
        prompt: { type: 'string', minLength: 1, maxLength: PLAN_PROMPT_MAX },
        schedule: { type: 'object' }, source: { anyOf: [routineSourceSchema, { type: 'null' }] },
        appSource: { anyOf: [appSourceSchema, { type: 'null' }] },
        issueWatch: { anyOf: [issueWatchSchema, { type: 'null' }] },
        until: { anyOf: [ROUTINE_UNTIL_SCHEMA, { type: 'null' }] }, notifyOnlyOnChange: { type: 'boolean' },
        saveResults: { type: 'boolean' },
        skillId: { anyOf: [{ type: 'string', minLength: 1, maxLength: SKILL_ID_MAX }, { type: 'null' }] },
        trigger: { anyOf: [mailTriggerSchema, { type: 'null' }] },
      } },
    },
  } } }, async request =>
    app.workspace.updateRoutine(request.params.id, request.params.routineId, request.body.patch, request.body.expectedRevision));
  server.delete<{Params:{id:string;routineId:string};Body:{expectedRevision?:number}|undefined}>('/api/bots/:id/routines/:routineId',{schema:{body:{type:'object',additionalProperties:false,properties:{expectedRevision:{type:'integer',minimum:1}}}}},async request=>app.workspace.deleteRoutine(request.params.id,request.params.routineId,request.body?.expectedRevision));
  server.post<{ Params: { id: string }; Body: { title: string; content: string; requestId: string } }>('/api/bots/:id/library', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['title', 'content', 'requestId'], properties: {
      title: { type: 'string', minLength: 1, maxLength: 120 }, content: { type: 'string', minLength: 1, maxLength: 12000 }, requestId,
    },
  } } }, async (request, reply) => reply.code(201).send(app.workspace.addLibrary(request.params.id, request.body)));
  server.post<{ Params: { id: string }; Body: { taskId: string } }>('/api/bots/:id/library/from-result', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['taskId'],
    properties: { taskId: { type: 'string', minLength: 1, maxLength: 80 } },
  } } }, async (request, reply) => {
    const { note, created } = app.library.saveResult(request.params.id, request.body.taskId);
    return reply.code(created ? 201 : 200).send(note);
  });
  server.delete<{ Params: { id: string; entryId: string } }>('/api/bots/:id/library/:entryId', async request =>
    app.library.delete(request.params.id, request.params.entryId));
  server.get<{ Params: { id: string; entryId: string } }>('/api/bots/:id/library/:entryId', async request =>
    app.library.get(request.params.id, request.params.entryId));
  server.post<{
    Params: { id: string };
    Body: { requestId: string; fileName: string; bytes: string };
  }>('/api/bots/:id/library/import-document', {
    // 8 MiB of base64 plus the JSON envelope; larger uploads are refused before parsing.
    bodyLimit: 12 * 1024 * 1024,
    schema: { body: {
      type: 'object', required: ['requestId', 'fileName', 'bytes'], additionalProperties: false,
      properties: { requestId, fileName: { type: 'string', maxLength: 120 }, bytes: { type: 'string', maxLength: 11 * 1024 * 1024 } },
    } },
  }, async (request, reply) => reply.code(201).send(await app.library.importDocument(request.params.id, request.body)));
  server.post<{ Params: { id: string }; Body: { requestId: string; fileName: string; content: string } }>('/api/bots/:id/library/import', { schema: { body: {
    type: 'object', required: ['requestId','fileName','content'], additionalProperties: false, properties: { requestId, fileName: { type:'string', maxLength:120 }, content:{type:'string',maxLength:12000} },
  } } }, async (request,reply) => reply.code(201).send(app.library.import(request.params.id,request.body)));
  server.patch<{ Params: { id:string; entryId:string }; Body: { expectedRevision:number; patch:{title:string;content:string} } }>('/api/bots/:id/library/:entryId',{schema:{body:{type:'object',required:['expectedRevision','patch'],additionalProperties:false,properties:{expectedRevision:{type:'integer',minimum:1},patch:{type:'object',required:['title','content'],additionalProperties:false,properties:{title:{type:'string',maxLength:120},content:{type:'string',maxLength:12000}}}}}}},async request=>app.library.update(request.params.id,request.params.entryId,request.body.expectedRevision,request.body.patch));
  server.get<{ Params: { id:string; entryId:string } }>('/api/bots/:id/library/:entryId/download', async (request,reply) => {
    if (app.library.get(request.params.id, request.params.entryId).document) {
      const original = await app.library.original(request.params.id, request.params.entryId);
      return reply.header('content-disposition', attachment(original.fileName)).header('cache-control', 'no-store')
        .type(original.contentType).send(original.bytes);
    }
    const file=app.library.download(request.params.id,request.params.entryId);
    return reply.header('content-disposition',attachment(file.fileName)).header('cache-control','no-store').type('text/plain; charset=utf-8').send(file.content);
  });
  server.patch<{ Params: { id: string }; Body: { expectedProfileVersion: number; patch: Partial<Pick<BotDefinition, 'name' | 'purpose' | 'hidden' | 'pinned'>> } }>(
    '/api/bots/:id', { schema: { body: { type: 'object', additionalProperties: false, required: ['expectedProfileVersion', 'patch'], properties: {
      expectedProfileVersion: { type: 'integer', minimum: 1 }, patch: { type: 'object', additionalProperties: false, properties: {
        name: { type: 'string' }, purpose: { type: 'string' }, hidden: { type: 'boolean' }, pinned: { type: 'boolean' },
      } },
    } } } }, async request => app.bots.update(request.params.id, request.body.expectedProfileVersion, request.body.patch));
  server.post<{ Params: { id: string }; Body: { requestId: string } }>('/api/bots/:id/duplicate', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['requestId'], properties: { requestId },
  } } }, async request => app.bots.duplicate(request.params.id, request.body.requestId));
  server.post<{ Params: { id: string } }>('/api/bots/:id/archive', async request => app.archiveBot(request.params.id));
  server.post<{ Params: { id: string } }>('/api/bots/:id/restore', async request => app.bots.restore(request.params.id));
  server.get<{ Params: { id: string } }>(
    '/api/bots/:id/capabilities',
    async request => app.capabilities.get(request.params.id)
  );
  server.patch<{
    Params: { id: string };
    Body: { expectedRevision: number; patch: { web: boolean } };
  }>(
    '/api/bots/:id/capabilities',
    {
      schema: {
        body: {
          type: 'object',
          required: ['expectedRevision', 'patch'],
          additionalProperties: false,
          properties: {
            expectedRevision: { type: 'integer', minimum: 0 },
            patch: {
              type: 'object',
              required: ['web'],
              additionalProperties: false,
              properties: { web: { type: 'boolean' } },
            },
          },
        },
      },
    },
    async request =>
      app.capabilities.update(
        request.params.id,
        request.body.expectedRevision,
        request.body.patch
      )
  );
  server.post<{
    Params: { id: string };
    Body: {
      content: string; requestId: string; noteIds?: string[]; attachmentIds?: string[]; revisionOf?: string; quoteMessageId?: string;
      resendOf?: string; digestItemIndex?: number; pageReference?: PageReferenceInput; appSource?: AppSource;
    };
  }>('/api/bots/:id/messages', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['content', 'requestId'], properties: {
      content: { type: 'string', minLength: 1, maxLength: MESSAGE_MAX }, requestId,
      appSource: appSourceSchema,
      revisionOf: { type: 'string', minLength: 1, maxLength: 160 },
      pageReference: { type: 'object', additionalProperties: false, required: ['id', 'version'],
        properties: { id: { type: 'string', minLength: 1, maxLength: 160 }, version: { type: 'integer', minimum: 1 } } },
      noteIds: { type: 'array', maxItems: LIBRARY_MAX_NOTES, items: { type: 'string', minLength: 1, maxLength: 160 } },
      attachmentIds: { type: 'array', maxItems: LIBRARY_CONTEXT_NOTES, items: { type: 'string', minLength: 1, maxLength: 160 } },
      resendOf: { type: 'string', minLength: 1, maxLength: 160 },
      quoteMessageId: { type: 'string', minLength: 1, maxLength: 160 },
      digestItemIndex: { type: 'integer', minimum: 0, maximum: DIGEST_ITEMS_MAX - 1 },
    },
  } } }, async (request, reply) => {
    const {
      content, requestId: id, noteIds, attachmentIds, revisionOf, quoteMessageId, digestItemIndex, resendOf, pageReference, appSource,
    } = request.body;
    const options = { noteIds, attachmentIds, revisionOf, quoteMessageId, digestItemIndex, resendOf, pageReference, appSource };
    return reply.code(202).send(presentTask(app.tasks.send(request.params.id, content, id, options)));
  });
  server.get<{ Params: { id: string; requestId: string } }>('/api/bots/:id/messages/requests/:requestId', async request =>
    presentTask(app.tasks.admittedRequest(request.params.id, request.params.requestId)));
  server.put<{ Params: { id: string; messageId: string }; Body: { emoji: string | null } }>(
    '/api/bots/:id/messages/:messageId/reaction',
    { schema: { body: {
      type: 'object', additionalProperties: false, required: ['emoji'],
      properties: { emoji: { type: ['string', 'null'], enum: [...REACTION_EMOJIS, null] } },
    } } },
    async request => ({ message: app.tasks.react(request.params.id, request.params.messageId, request.body.emoji) }),
  );
  server.post<{ Params: { id: string }; Body: { url: string } }>('/api/bots/:id/public-material', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['url'],
      properties: { url: { type: 'string', maxLength: RESOURCE_INPUT_CHARACTERS } },
    } },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return app.previewPublicMaterial(request.params.id, request.body.url, devices.local(request));
  });
  server.get<{ Params: { id: string } }>('/api/bots/:id/attachments', async request =>
    ({ attachments: app.library.attachments(request.params.id) }));
  server.post<{ Params: { id: string }; Body: AttachmentInput }>('/api/bots/:id/attachments', {
    bodyLimit: ATTACHMENT_BODY_BYTES,
    schema: { body: ATTACHMENT_BODY_SCHEMA },
  }, async (request, reply) => reply.code(201).send(await app.library.attach(request.params.id, request.body)));
  server.post<{ Params: { id: string; attachmentId: string } }>('/api/bots/:id/attachments/:attachmentId/keep', async (request, reply) =>
    reply.code(201).send(app.library.keep(request.params.id, request.params.attachmentId)));
  server.delete<{ Params: { id: string; attachmentId: string } }>('/api/bots/:id/attachments/:attachmentId', async request =>
    app.library.discard(request.params.id, request.params.attachmentId));
  server.get<{ Params: { id: string } }>('/api/tasks/:id', async request => presentTask(app.tasks.get(request.params.id)));
  server.get<{ Params: { id: string; child: string } }>('/api/tasks/:id/delegations/:child/result', async (request, reply) => {
    const owner = workspaceOwner();
    reply.header('cache-control', 'no-store');
    return delegationResult(ownedTask(request.params.id, owner), ownedTask(request.params.child, owner));
  });
  server.get<{ Params: { id: string } }>('/api/tasks/:id/steps', async request => {
    const task = app.tasks.get(request.params.id);
    const steps = app.tasks.steps(task.taskId);
    return { steps: task.messageRecalledAt ? steps.map(({ appRead: _hidden, ...step }) => step) : steps };
  });
  server.post<{ Params: { id: string }; Body: { saved: boolean } }>('/api/tasks/:id/deliverable', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['saved'], properties: { saved: { type: 'boolean' } },
    } },
  }, async request => {
    const task = ownedTask(request.params.id);
    const deliverable = app.deliverables.setSaved(task, request.body.saved);
    return { deliverable, period: request.body.saved ? app.deliverables.period(task) : undefined };
  });
  // 下载 Markdown is the deliverable itself; the reply plus input snapshots is the separate work record.
  server.get<{ Params: { id: string } }>('/api/tasks/:id/artifact', async (request, reply) => {
    const task = ownedTask(request.params.id);
    const deliverable = app.deliverables.forTask(task.taskId);
    if (deliverable?.page || deliverable?.excluded === false) app.pages.readBody(deliverable.id);
    const file = deliverableDownload(task, deliverable?.version ?? 1, deliverable);
    return reply.header('content-disposition', attachment(file.fileName)).header('cache-control', 'no-store')
      .type('text/markdown; charset=utf-8').send(file.content);
  });
  server.get<{ Params: { id: string } }>('/api/tasks/:id/record', async (request, reply) => {
    const task = ownedTask(request.params.id);
    const deliverable = app.deliverables.forTask(task.taskId);
    if (deliverable?.page || deliverable?.excluded === false) app.pages.readBody(deliverable.id);
    const file = chatArtifact(task, deliverable);
    return reply.header('content-disposition', attachment(file.fileName)).header('cache-control', 'no-store')
      .type('text/markdown; charset=utf-8').send(file.content);
  });
  server.post<{ Params: { id: string }; Body: { requestId: string } }>(
    '/api/tasks/:id/retry-simulation',
    { schema: { body: {
      type: 'object', additionalProperties: false, required: ['requestId'], properties: { requestId },
    } } },
    async (request, reply) => reply.code(202).send(
      presentTask(app.tasks.retrySimulation(request.params.id, request.body.requestId)),
    ),
  );
  server.post<{ Params: { id: string }; Body: { requestId: string } }>('/api/tasks/:id/retry-reply', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['requestId'], properties: { requestId },
  } } }, async (request, reply) => reply.code(202).send(presentTask(app.tasks.retryReply(request.params.id, request.body.requestId))));
  server.post<{ Params: { id: string; messageId: string } }>('/api/bots/:id/messages/:messageId/recall', async request => {
    const { message, task } = await app.recallMessage(request.params.id, request.params.messageId);
    return { message, ...(task ? { task: presentTask(task) } : {}) };
  });
  server.post<{
    Params: { id: string; taskId: string };
    Body: { content: string; revision: number; requestId: string };
  }>('/api/bots/:id/tasks/:taskId/steer', {
    // Fastify strips unknown properties by default. Never silently drop an attempted change to the source or grants.
    preValidation: async request => {
      const body = request.body;
      if (!Number.isSafeInteger(body?.revision) || typeof body?.content !== 'string' || typeof body?.requestId !== 'string'
        || Object.keys(body).some(key => !['content', 'revision', 'requestId'].includes(key))) {
        throw new AppError('只能调整这次的文字要求，沿用原有资料和权限', 400);
      }
    },
    schema: { body: {
      type: 'object', required: ['content', 'revision', 'requestId'], additionalProperties: false,
      properties: {
        content: { type: 'string', minLength: 1, maxLength: MESSAGE_MAX }, revision: { type: 'integer', minimum: 1 }, requestId,
      },
    } },
  }, async (request, reply) => {
    const { content, revision, requestId: key } = request.body;
    const { id, taskId } = request.params;
    const successor = app.tasks.steer(id, taskId, revision, content, key);
    app.dispatcher.stopForCorrection(taskId);
    return reply.code(202).send(presentTask(successor));
  });
  server.post<{ Params: { id: string } }>('/api/tasks/:id/cancel', async request => {
    await app.cancelTask(request.params.id);
    return presentTask(app.tasks.get(request.params.id));
  });
  const streams = new Set<() => void>();
  server.get<{ Params: { id: string } }>('/api/tasks/:id/events', async (request, reply) => {
    app.tasks.get(request.params.id);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    let last = '';
    const emit = () => {
      const snapshot = JSON.stringify(presentTask(app.tasks.get(request.params.id)));
      if (last !== snapshot) {
        reply.raw.write(`event: snapshot\ndata: ${snapshot}\n\n`);
        last = snapshot;
      }
    };
    const unsubscribeDelta = app.onDelta(delta => {
      if (delta.taskId === request.params.id && !reply.raw.writableEnded) {
        reply.raw.write(`event: delta\ndata: ${JSON.stringify(delta)}\n\n`);
      }
    });
    const timer = setInterval(emit, 500);
    const close = () => {
      clearInterval(timer);
      unsubscribeDelta();
      streams.delete(close);
      reply.raw.end();
    };
    streams.add(close);
    reply.raw.on('close', close);
    emit();
  });
  server.get<{
    Querystring: { after?: string };
  }>('/api/events', async (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    reply.raw.flushHeaders();

    let cursor = 0;
    const lastId = request.headers['last-event-id'];
    if (typeof lastId === 'string' && lastId.trim() !== '') {
      const parsed = Number(lastId);
      if (Number.isInteger(parsed) && parsed >= 0) {
        cursor = parsed;
      }
    } else if (request.query.after !== undefined) {
      const parsed = Number(request.query.after);
      if (Number.isInteger(parsed) && parsed >= 0) {
        cursor = parsed;
      }
    }

    const minSeq = app.store.minEventSeq();
    // A restored backup can also move the stream behind the browser. Persist the reset id across native reconnects.
    const latest = app.store.latestEventSeq();
    if (cursor > latest || cursor < minSeq - 1) {
      reply.raw.write(`id: ${latest}\nevent: reset\ndata: ${JSON.stringify({ latest })}\n\n`);
      cursor = latest;
    }

    for (const delta of app.activeDeltas()) {
      reply.raw.write(`event: delta\ndata: ${JSON.stringify(delta)}\n\n`);
    }

    let closed = false;
    const pushEvents = () => {
      if (closed || reply.raw.writableEnded) return;
      const events = app.store.eventsAfter(cursor);
      if (events.length > 0) {
        const lastSeq = events[events.length - 1].seq;
        cursor = lastSeq;
        reply.raw.write(`id: ${lastSeq}\nevent: events\ndata: ${JSON.stringify(events)}\n\n`);
      }
    };

    pushEvents();

    const unsubscribe = app.store.onEvent(() => {
      pushEvents();
    });

    const unsubscribeDelta = app.onDelta(delta => {
      if (!closed && !reply.raw.writableEnded) {
        reply.raw.write(`event: delta\ndata: ${JSON.stringify(delta)}\n\n`);
      }
    });

    const fallbackTimer = setInterval(pushEvents, 1000);
    const pingTimer = setInterval(() => {
      if (!closed && !reply.raw.writableEnded) {
        reply.raw.write(': ping\n\n');
      }
    }, 15000);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsubscribe();
      unsubscribeDelta();
      clearInterval(fallbackTimer);
      clearInterval(pingTimer);
      streams.delete(cleanup);
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    };

    streams.add(cleanup);
    reply.raw.on('close', cleanup);
  });
  let draining = false;
  server.addHook('preClose', async () => {
    draining = true;
    for (const close of streams) close();
  });
  server.addHook('onSend', async (_request, reply, payload) => {
    // A request finishing during shutdown must not leave its connection open waiting for another request.
    if (draining) reply.header('connection', 'close');
    return payload;
  });
  const webRoot = webRootFor(import.meta.url);
  if (existsSync(webRoot)) {
    await registerWebFiles(server, webRoot);
  } else {
    server.get('/', async () => ({
      message: '运行 pnpm build 后打开应用；开发界面使用 pnpm dev:web',
      mode: app.models.availability().mode,
    }));
  }
  return server;
}
