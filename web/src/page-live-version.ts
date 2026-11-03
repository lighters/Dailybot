import type { Deliverable } from '../../src/contracts/deliverable';
import type { TaskRecord } from '../../src/contracts/domain';

export type PageRevisionTask = Pick<TaskRecord, 'taskId' | 'pageReference' | 'parentTaskId' | 'messageRecalledAt'>;
export type PageRevisionTurn = { taskId: string; referenceId: string; rootId: string; version: number };

export function rememberPageRevision(page: Deliverable, task: PageRevisionTask): PageRevisionTurn | undefined {
  const reference = task.pageReference;
  if (reference?.action !== 'revise' || reference.id !== page.id || reference.groupId !== page.groupId
    || reference.rootId !== page.rootId || reference.version !== page.version) return undefined;
  return { taskId: task.taskId, referenceId: page.id, rootId: page.rootId, version: page.version };
}

export function selectPageRevision(
  current: Deliverable, turn: PageRevisionTurn | undefined, tasks: readonly PageRevisionTask[],
  pages: readonly Deliverable[], children: readonly PageRevisionTask[] = [],
): Deliverable | undefined {
  if (!turn || current.rootId !== turn.rootId) return undefined;
  const matches = (task: PageRevisionTask) => {
    const reference = task.pageReference;
    return !task.messageRecalledAt && reference?.action === 'revise' && reference.groupId === current.groupId
      && reference.id === turn.referenceId && reference.rootId === turn.rootId && reference.version === turn.version;
  };
  const parent = tasks.find(task => task.taskId === turn.taskId);
  if (!parent || !matches(parent)) return undefined;
  const round = new Set([
    parent.taskId,
    ...children.filter(task => task.parentTaskId === parent.taskId && matches(task)).map(task => task.taskId),
  ]);
  return pages.filter(page => page.rootId === current.rootId && page.groupId === current.groupId
    && page.excluded !== true && Boolean(page.page || page.excluded === false)
    && page.version > current.version && round.has(page.taskId))
    .reduce<Deliverable | undefined>((latest, page) => {
      if (!latest || page.version > latest.version) return page;
      return page.version === latest.version && page.createdAt > latest.createdAt ? page : latest;
    }, undefined);
}
