import type { FastifyInstance } from 'fastify';
import type { Application } from '../app/bootstrap.js';
import { AppError, MESSAGE_MAX, type TaskRecord } from '../contracts/domain.js';
import { GROUP_MEMBER_MAX, GROUP_NAME_MAX, groupConversationId } from '../contracts/group-chat.js';
import { LIBRARY_CONTEXT_NOTES } from '../contracts/library-context.js';
import type { PageReferenceInput } from '../contracts/pages.js';
import { ATTACHMENT_BODY_BYTES, ATTACHMENT_BODY_SCHEMA, type AttachmentInput } from '../bots/library.js';

const ID = { type: 'string', minLength: 1, maxLength: 160 } as const;
const MEMBERS = { type: 'array', minItems: 1, maxItems: GROUP_MEMBER_MAX, items: ID } as const;
/** Every assistant of the group may be mentioned once, the host included (the host's @ is ignored). */
const MENTIONS = { type: 'array', maxItems: GROUP_MEMBER_MAX + 1, items: ID } as const;
const NAME = { type: 'string', maxLength: GROUP_NAME_MAX } as const;
const CHAT_PAGE = 200;
const CHAT_PAGE_MAX = 1000;
const RECENT_RUNS = 50;

function pageSize(limit: string | undefined): number {
  if (limit === undefined) return CHAT_PAGE;
  const parsed = Number(limit);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > CHAT_PAGE_MAX) {
    throw new AppError(`limit 必须是 1 到 ${CHAT_PAGE_MAX} 之间的整数`, 400);
  }
  return parsed;
}

/**
 * The group's own API. Stopping uses POST /api/tasks/:id/cancel like any task: the message's task stops everyone,
 * a member's task stops only that member.
 */
export function registerGroupRoutes(
  server: FastifyInstance,
  app: Application,
  present: { task: (task: TaskRecord) => TaskRecord; chatTask: (task: TaskRecord) => TaskRecord },
) {
  server.get('/api/groups', async () => ({ groups: app.groups.list().map(group => app.groups.listing(group)) }));
  server.post<{ Body: { requestId: string; name?: string; memberBotIds: string[] } }>('/api/groups', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['requestId', 'memberBotIds'],
    properties: { requestId: ID, name: NAME, memberBotIds: MEMBERS },
  } } }, async (request, reply) => reply.code(201).send(app.groups.create(request.body)));
  server.patch<{ Params: { id: string }; Body: { expectedRevision: number; name?: string; memberBotIds?: string[] } }>(
    '/api/groups/:id',
    { schema: { body: {
      type: 'object', additionalProperties: false, required: ['expectedRevision'],
      properties: { expectedRevision: { type: 'integer', minimum: 1 }, name: { ...NAME, minLength: 1 }, memberBotIds: MEMBERS },
    } } },
    async request => app.groups.update(request.params.id, request.body),
  );
  server.post<{ Params: { id: string } }>('/api/groups/:id/archive', async request => app.groups.archive(request.params.id));
  server.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/api/groups/:id/chat', async request => {
    const group = app.groups.get(request.params.id);
    const limit = pageSize(request.query.limit);
    const paged = app.groups.messages(group.groupId, limit + 1);
    const hasMore = paged.length > limit;
    const messages = hasMore ? paged.slice(paged.length - limit) : paged;
    const byId = new Map<string, TaskRecord>();
    const current = app.groups.inProgress(group.groupId);
    if (current) byId.set(current.taskId, current);
    for (const message of messages) {
      if (message.taskId && !byId.has(message.taskId)) byId.set(message.taskId, app.tasks.get(message.taskId));
    }
    const parents = [...byId.values()].filter(task => task.origin === 'group');
    const members = parents.flatMap(parent => app.tasks.children(parent.taskId));
    const parentIds = new Set(parents.map(parent => parent.taskId));
    const proposals = app.proposals.listForBot(group.hostBotId).filter(proposal => parentIds.has(proposal.taskId));
    const deliverables = [...parents, ...members].flatMap(task => app.deliverables.forTask(task.taskId) ?? [])
      .filter(page => {
        if (!page.page) return true;
        try { app.pages.read(page.id); return true; } catch (error) {
          if (error instanceof AppError) return false;
          throw error;
        }
      });
    return {
      ...app.groups.listing(group),
      messages,
      deliverables,
      pages: deliverables.filter(page => {
        if (!page.page && page.excluded !== false) return false;
        try { app.pages.read(page.id); return true; } catch (error) {
          if (error instanceof AppError) return false;
          throw error;
        }
      }),
      tasks: parents.map(present.chatTask),
      delegatedTasks: members.map(present.chatTask),
      proposals,
      // A member's command waiting for approval is decided here: no other chat shows a group's tasks.
      commands: app.computer.commands.listForTasks([...parents, ...members].map(task => task.taskId)),
      questions: app.questions.listForGroup(group.groupId),
      hasMore,
    };
  });
  server.get<{ Params: { id: string } }>('/api/groups/:id/runs', async request => ({
    runs: app.groups.runs(request.params.id, RECENT_RUNS).reverse().map(present.chatTask),
  }));
  server.post<{
    Params: { id: string };
    Body: {
      content: string; requestId: string; mentions?: string[]; quoteMessageId?: string; attachmentIds?: string[]; revisionOf?: string;
      pageReference?: PageReferenceInput;
    };
  }>('/api/groups/:id/messages', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['content', 'requestId'], properties: {
      content: { type: 'string', minLength: 1, maxLength: MESSAGE_MAX }, requestId: ID, mentions: MENTIONS, quoteMessageId: ID,
      attachmentIds: { type: 'array', maxItems: LIBRARY_CONTEXT_NOTES, items: ID }, revisionOf: ID,
      pageReference: { type: 'object', additionalProperties: false, required: ['id', 'version'],
        properties: { id: ID, version: { type: 'integer', minimum: 1 } } },
    },
  } } }, async (request, reply) => {
    const { content, requestId, mentions, quoteMessageId, attachmentIds, revisionOf, pageReference } = request.body;
    const task = app.groups.send(request.params.id, {
      content, mentions, clientRequestId: requestId,
      ...(quoteMessageId ? { quoteMessageId } : {}),
      ...(attachmentIds?.length ? { attachmentIds } : {}),
      ...(revisionOf ? { revisionOf } : {}),
      ...(pageReference ? { pageReference } : {}),
    });
    return reply.code(202).send(present.task(task));
  });
  server.get<{ Params: { id: string; requestId: string } }>('/api/groups/:id/messages/requests/:requestId', async request =>
    present.task(app.groups.admittedRequest(request.params.id, request.params.requestId)));
  // Files for the group's next message: kept under its host like a chat's, but only this group can send them.
  server.get<{ Params: { id: string } }>('/api/groups/:id/attachments', async request =>
    ({ attachments: app.library.groupAttachments(app.groups.get(request.params.id).groupId) }));
  server.post<{ Params: { id: string }; Body: AttachmentInput }>('/api/groups/:id/attachments', {
    bodyLimit: ATTACHMENT_BODY_BYTES,
    schema: { body: ATTACHMENT_BODY_SCHEMA },
  }, async (request, reply) => {
    const group = app.groups.active(request.params.id);
    return reply.code(201).send(await app.library.attach(group.hostBotId, request.body, group.groupId));
  });
  server.delete<{ Params: { id: string; attachmentId: string } }>('/api/groups/:id/attachments/:attachmentId', async request => {
    const group = app.groups.get(request.params.id);
    return app.library.discard(group.hostBotId, request.params.attachmentId, group.groupId);
  });
  server.post<{ Params: { id: string; messageId: string } }>('/api/groups/:id/messages/:messageId/recall', async request => {
    const group = app.groups.get(request.params.id);
    if (group.status !== 'active') throw new AppError('群聊已归档，不能撤回消息', 409);
    const conversation = groupConversationId(group.groupId);
    const { message, task } = await app.recallMessage(group.hostBotId, request.params.messageId, conversation);
    return { message, ...(task ? { task: present.task(task) } : {}) };
  });
}
