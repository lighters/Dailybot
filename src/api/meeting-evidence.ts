import type { FastifyInstance } from 'fastify';
import type { Application } from '../app/bootstrap.js';
import type { LibraryNote } from '../bots/workspace.js';
import { ConnectorError } from '../connectors/framework/contract.js';
import { APP_SOURCE_CHANGED, distinctTitles } from '../contracts/app-source.js';
import { AppError, type LibraryRevisionRecord, type TaskRecord } from '../contracts/domain.js';
import { LIBRARY_DOCUMENT_CHARACTERS } from '../contracts/library-context.js';
import { materialScope } from '../contracts/work-material.js';
import {
  canCheckMeeting, FEEDBACK_LABELS, MEETING_REASON_LIMIT,
  type MeetingComparison, type MeetingFeedback, type MeetingReview, type MeetingSource,
} from '../contracts/meeting-evidence.js';
import { contentHash } from '../evidence/service.js';
import { checkMeetingClaims } from '../meetings/claims.js';
import { bindingOf, documentRead, MEETING_READ, sameDocument, type DocumentRead } from '../meetings/document.js';
import { frozenVersion } from '../tools/library-tools.js';

type Material = { source: MeetingSource; content: string };

function bodyFor(app: Application, task: TaskRecord) {
  const result = app.deliverables.forTask(task.taskId);
  if (result?.page) return app.pages.readBody(result.id).content;
  return task.response ?? '';
}

function review(body: string, materials: Material[]): MeetingReview {
  const sources = materials.map(item => item.source);
  const texts = materials.map(({ source, content }) => ({ content, partial: source.state !== 'exact' }));
  return { sources, ...checkMeetingClaims(body, texts) };
}

// Only the materials actually carried with this turn. Never silently widen to the assistant's full library.
function localMaterials(app: Application, task: TaskRecord): Material[] {
  const context = task.libraryContext ?? [];
  const titles = distinctTitles(context.map(note => ({ id: note.id, name: note.title })));
  return context.map(note => {
    const item = task.librarySnapshot?.find(entry => entry.noteId === note.id && entry.revision === note.revision);
    const source: MeetingSource = {
      title: titles.get(note.id) ?? note.title, service: note.attachment ? '附件' : '资料',
      revision: note.revision, readAt: task.createdAt, state: 'unavailable',
    };
    const missing = { source, content: '' };
    if (!item?.contentHash || item.title !== note.title) return missing;
    const archive = app.store.get<LibraryRevisionRecord>('bot-library-rev', item.noteId + ':' + item.revision);
    if (archive && (archive.botId !== task.botId || archive.noteId !== item.noteId || archive.revision !== item.revision)) return missing;
    const live = app.store.get<LibraryNote>('bot-library', item.noteId);
    if (!note.attachment && live?.botId !== task.botId) return missing;
    const frozen = frozenVersion(app.store, item);
    if (frozen.status !== 'available' || frozen.title !== note.title) return missing;
    const scope = materialScope(frozen.content);
    if (scope) source.scope = scope.scope;
    const cut = scope?.partial || note.truncated || item.length >= LIBRARY_DOCUMENT_CHARACTERS
      || (live?.revision === item.revision && live.document?.truncated);
    source.state = cut ? 'partial' : 'exact';
    return { source, content: frozen.content };
  });
}

/** Only a previous standalone meeting attachment, never a connected document, group, or another assistant's files. */
function attachmentComparison(app: Application, task: TaskRecord, compareTaskId?: string) {
  const choices: MeetingComparison['choices'] = [];
  let previous: MeetingReview | undefined;
  if (task.libraryContext?.some(note => note.attachment)) {
    const recent = app.store.listWhere<TaskRecord>('task', { botId: task.botId, order: 'desc', limit: 30, topLevel: true });
    for (const prior of recent.reverse()) {
      if (prior.createdAt >= task.createdAt || prior.botId !== task.botId || prior.appSource || prior.origin !== 'chat'
        || prior.botSnapshot.ownerId !== task.botSnapshot.ownerId || !canCheckMeeting(prior)) continue;
      const files = prior.libraryContext?.filter(note => note.attachment);
      if (files?.length !== 1) continue;
      const [material] = localMaterials(app, { ...prior, libraryContext: files });
      if (material.source.state === 'unavailable') continue;
      const { title, revision, readAt } = material.source;
      choices.push({ taskId: prior.taskId, title, revision, readAt });
      if (prior.taskId === compareTaskId) previous = review(bodyFor(app, prior), [material]);
    }
  }
  if (compareTaskId && !previous) throw new AppError('对照资料已不可用，请重新选择。', 409);
  return { choices, previous };
}

/** Recheck the task, owner and live binding before and after I/O, including when a second document took longer. */
function authorized(app: Application, task: TaskRecord, read: DocumentRead) {
  const fresh = app.tasks.get(task.taskId);
  const { appSource: source, appSourceReceipt: receipt, botId } = fresh;
  const bot = app.bots.get(botId);
  const grant = fresh.connectorGrants?.[0];
  if (!source || !receipt || !grant || !grant.principalKey || grant.connectionRevision !== source.revision
    || bot.status !== 'active' || bot.ownerId !== fresh.botSnapshot.ownerId || fresh.messageRecalledAt
    || fresh.status !== 'succeeded' || read.taskId !== fresh.taskId || read.botId !== botId || bindingOf(fresh) !== read.binding
    || !app.connectors.matchesBinding(source.connectorId, grant)) throw new AppError(APP_SOURCE_CHANGED, 409);
  const current = app.tasks.freezeConnectorContext(botId, source).appSourceReceipt;
  if (current?.service !== receipt.service || current.wecomPage !== receipt.wecomPage) throw new AppError(APP_SOURCE_CHANGED, 409);
  return { source, receipt, grant };
}

async function readMaterial(app: Application, task: TaskRecord, read: DocumentRead, signal: AbortSignal): Promise<Material> {
  const { source: original, receipt, grant } = authorized(app, task, read);
  const source: MeetingSource = {
    service: receipt.service, title: receipt.title, readAt: read.readAt, revision: read.revision, state: 'unavailable',
  };
  const missing = { source, content: '' };
  if (read.ambiguous) return missing;
  const { connectorId, resource } = original;
  const args = { page: resource, ...(read.markdown ? { format: 'markdown' } : {}) };
  const authorization = { botId: task.botId, ...grant };
  const result = await app.connectors.read(connectorId, read.tool, args, resource, signal, authorization).catch(error => {
    authorized(app, task, read);
    if (!(error instanceof ConnectorError)) return undefined;
    if (error.kind === 'needs_reauth') {
      app.connectors.markNeedsReauth(connectorId);
      throw new AppError(APP_SOURCE_CHANGED, 409);
    }
    if (error.kind === 'forbidden') throw new AppError('原账号已无权查看这份文档。', 403);
    return undefined;
  });
  authorized(app, task, read);
  const current = documentRead(task, read.tool, args, result);
  if (!current) return missing;
  if (!sameDocument(read, current.read)) {
    source.state = 'changed';
    return missing;
  }
  source.state = read.partial || current.read.partial ? 'partial' : 'exact';
  return { source, content: current.content };
}

async function inspect(
  app: Application, task: TaskRecord, compareTaskId: string | undefined, signal: AbortSignal,
): Promise<MeetingComparison> {
  const body = bodyFor(app, task);
  const feedback = feedbackFor(app, task);
  const bot = app.bots.get(task.botId);
  if (!canCheckMeeting(task, body) || bot.ownerId !== task.botSnapshot.ownerId || bot.status !== 'active') {
    throw new AppError('本次会议成果不可用。', 404);
  }
  const denied = () => new AppError('对照资料已不可用，请重新选择。', 409);
  const read = app.store.get<DocumentRead>(MEETING_READ, task.taskId);
  if (!task.appSource) {
    return { ...review(body, localMaterials(app, task)), ...attachmentComparison(app, task, compareTaskId), feedback };
  }
  if (!read) {
    if (compareTaskId) throw denied();
    app.tasks.freezeConnectorContext(task.botId, task.appSource);
    return { ...review(body, []), choices: [], feedback };
  }
  authorized(app, task, read);
  const original = task.appSource;
  const recent = app.store.listWhere<DocumentRead>(MEETING_READ, { botId: task.botId, order: 'desc', limit: 30 }).reverse();
  const earlier = (candidate: DocumentRead) => {
    if (candidate.taskId === task.taskId || candidate.ambiguous || candidate.readAt > read.readAt) return;
    const prior = app.store.get<TaskRecord>('task', candidate.taskId);
    if (!prior || prior.botId !== task.botId || prior.botSnapshot.ownerId !== bot.ownerId
      || prior.appSource?.connectorId !== original.connectorId || prior.appSource.revision !== original.revision) return;
    try {
      const { receipt } = authorized(app, prior, candidate);
      if (canCheckMeeting(prior)) return { prior, read: candidate, title: receipt.title };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
    }
  };
  const previous = recent.find(item => item.taskId === compareTaskId);
  const selected = previous && earlier(previous);
  if (compareTaskId && !selected) throw denied();
  const material = await readMaterial(app, task, read, signal);
  const older = selected && await readMaterial(app, selected.prior, selected.read, signal);
  authorized(app, task, read);
  if (selected) authorized(app, selected.prior, selected.read);
  // Even an unselected title may have lost its grant while either document was in flight.
  const choices = recent.flatMap(candidate => {
    const item = earlier(candidate);
    const { taskId, readAt, revision } = candidate;
    return item ? [{ taskId, readAt, revision, title: item.title }] : [];
  });
  return {
    ...review(body, [material]), choices, feedback,
    ...(selected && older ? { previous: review(bodyFor(app, selected.prior), [older]) } : {}),
  };
}

const FEEDBACK = 'meeting-feedback';
const feedbackFor = (app: Application, task: TaskRecord) => app.store.get<MeetingFeedback[]>(FEEDBACK, task.taskId) ?? [];

export function registerMeetingEvidence(
  server: FastifyInstance, app: Application, ownedTask: (id: string) => TaskRecord,
) {
  type FeedbackInput = Omit<MeetingFeedback, 'createdAt'> & { requestId: string };
  server.post<{ Params: { id: string }; Body: FeedbackInput }>('/api/tasks/:id/meeting-feedback', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['decision', 'requestId'],
      properties: {
        decision: { type: 'string', enum: Object.keys(FEEDBACK_LABELS) },
        reason: { type: 'string', maxLength: MEETING_REASON_LIMIT },
        requestId: { type: 'string', minLength: 1, maxLength: 160 },
      },
    } },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const task = ownedTask(request.params.id);
    const bot = app.bots.get(task.botId);
    if (!canCheckMeeting(task, bodyFor(app, task)) || bot.ownerId !== task.botSnapshot.ownerId || bot.status !== 'active') {
      throw new AppError('本次会议成果不可用。', 404);
    }
    const read = app.store.get<DocumentRead>(MEETING_READ, task.taskId);
    if (read) authorized(app, task, read);
    else if (task.appSource) app.tasks.freezeConnectorContext(task.botId, task.appSource);
    const { decision, requestId } = request.body;
    const reason = request.body.reason?.trim();
    if (decision === 'edit' && !reason) throw new AppError('请记录需要修改的原因。');
    const key = FEEDBACK + ':' + task.taskId + ':' + requestId;
    const createdAt = app.store.once(key, contentHash(JSON.stringify([decision, reason])), () => {
      const item = { decision, ...(reason ? { reason } : {}), createdAt: new Date().toISOString() };
      app.store.put(FEEDBACK, task.taskId, [...feedbackFor(app, task), item]);
      return item.createdAt;
    });
    return { createdAt };
  });

  server.post<{ Params: { id: string }; Body: { compareTaskId?: string } }>('/api/tasks/:id/meeting-evidence', {
    schema: { body: {
      type: 'object', additionalProperties: false,
      properties: { compareTaskId: { type: 'string', minLength: 1, maxLength: 160 } },
    } },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once('close', abort);
    try {
      return await inspect(app, ownedTask(request.params.id), request.body.compareTaskId, controller.signal);
    } finally {
      reply.raw.removeListener('close', abort);
    }
  });
}
