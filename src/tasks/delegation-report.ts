import { AppError, taskDelegations, type TaskRecord } from '../contracts/domain.js';
import { requestsWebSource, webSourceGap } from '../contracts/delegation-web.js';
import type { ProductStore } from '../storage/product-store.js';

const INLINE_REPLY_MAX = 280;
const MAX_SOURCES = 3;
const CREDENTIAL_FIELD = /token|secret|signature|password|credential|auth|(?:^|[-_])(?:api[-_]?)?key$|^sig$/iu;

/** A listing, never part of a model request or a second durable copy of the reply. */
export type ListedDelegation = TaskRecord & {
  report?: { excerpt?: string; sources: string[]; materialTruncated?: true };
};

function matches(parent: TaskRecord | undefined, child: TaskRecord) {
  return parent && parent.botSnapshot.isMain && (parent.origin ?? 'chat') === 'chat'
    && child.origin === 'delegation' && child.parentTaskId === parent.taskId
    && !parent.groupId && !child.groupId && !parent.messageRecalledAt && !child.messageRecalledAt
    && child.botSnapshot.ownerId === parent.botSnapshot.ownerId
    && taskDelegations(parent).some(receipt => receipt.childTaskId === child.taskId && receipt.botId === child.botId);
}

export function delegationResult(parent: TaskRecord, child: TaskRecord) {
  if (!matches(parent, child) || child.status !== 'succeeded' || !child.response) {
    throw new AppError('这次交办没有可查看的回复。', 404);
  }
  return { response: child.response };
}

/** One lookup for the visible batch. Only web_fetch records successful reads, never use links in the answer. */
function sources(store: ProductStore, accepted: Map<string, string>) {
  const links = new Map<string, string[]>();
  if (!accepted.size) return links;
  const pages = store.db.prepare(`SELECT bot_id AS botId, json_extract(data,'$.taskId') AS taskId,
      json_extract(data,'$.finalUrl') AS url FROM records
    WHERE kind='web-evidence' AND bot_id IN (SELECT value FROM json_each(?))
      AND json_extract(data,'$.taskId') IN (SELECT value FROM json_each(?))
    ORDER BY rowid DESC`).all(JSON.stringify([...new Set(accepted.values())]), JSON.stringify([...accepted.keys()]));
  for (const { taskId, botId, url } of pages) {
    if (typeof taskId !== 'string' || accepted.get(taskId) !== botId || typeof url !== 'string' || url.length > 2048) continue;
    const items = links.get(taskId) ?? [];
    if (items.length >= MAX_SOURCES || !URL.canParse(url)) continue;
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || items.includes(parsed.href)) continue;
    if ([...parsed.searchParams.keys()].some(key => CREDENTIAL_FIELD.test(key)) || CREDENTIAL_FIELD.test(parsed.hash)) continue;
    items.push(parsed.href);
    links.set(taskId, items);
  }
  return links;
}

/** Tell the summarizer there is a gap without disclosing a URL, search query or page text. */
export function delegationGap(store: ProductStore, child: TaskRecord) {
  if (child.status !== 'succeeded' || child.messageRecalledAt || !requestsWebSource(child.prompt)) return;
  if (!sources(store, new Map([[child.taskId, child.botId]])).has(child.taskId)) return webSourceGap(child.capabilities?.web);
}

/** A chat update should not reload a specialist's long answer and all earlier assistants' input copies. */
export function delegationReports(
  store: ProductStore, parents: TaskRecord[], children: TaskRecord[], present: (task: TaskRecord) => TaskRecord,
): ListedDelegation[] {
  if (!children.length) return [];
  const byId = new Map(parents.map(task => [task.taskId, task]));
  const accepted = new Map<string, string>();
  for (const child of children) {
    if (child.parentTaskId && child.status === 'succeeded' && matches(byId.get(child.parentTaskId), child)) {
      accepted.set(child.taskId, child.botId);
    }
  }
  const links = sources(store, accepted);
  return children.map(child => {
    const listed = present(child);
    if (child.origin !== 'delegation') return listed;
    const { response, ...rest } = listed;
    rest.priorDelegations = rest.priorDelegations?.map(({ response: _text, ...prior }) => prior);
    if (!accepted.has(child.taskId)) return rest;
    const excerpt = response && response.length > INLINE_REPLY_MAX
      ? response.slice(0, INLINE_REPLY_MAX - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…' : undefined;
    return {
      ...rest, ...(!excerpt && response ? { response } : {}),
      report: { excerpt, sources: links.get(child.taskId) ?? [], materialTruncated: child.sharedMaterial?.truncated },
    };
  });
}
