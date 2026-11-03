import { describe, expect, it } from 'vitest';
import type { Deliverable } from '../src/contracts/deliverable';
import type { PageReference } from '../src/contracts/pages';
import { rememberPageRevision, selectPageRevision, type PageRevisionTask } from '../web/src/page-live-version';

const page: Deliverable = {
  id: 'dlv:original', rootId: 'dlv:original', taskId: 'original', botId: 'writer',
  title: '周报', version: 1, createdAt: '2026-11-03T09:00:00Z', page: { content: '旧正文', simulated: true },
};
const reference: PageReference = {
  id: page.id, rootId: page.rootId, version: page.version, taskId: page.taskId,
  title: page.title, content: '旧正文', botId: page.botId, action: 'revise',
};
const parent: PageRevisionTask = { taskId: 'sent-here', pageReference: reference };
const updated: Deliverable = {
  ...page, id: 'dlv:sent-here', taskId: parent.taskId, previousId: page.id, version: 2,
  page: { content: '本轮新正文', simulated: true },
};

function select(
  pages: Deliverable[], tasks: PageRevisionTask[] = [parent], children: PageRevisionTask[] = [],
) {
  return selectPageRevision(page, rememberPageRevision(page, parent), tasks, pages, children);
}

describe('the open Stage follows only its admitted revision turn', () => {
  it('selects the newly published body immediately, without waiting for a successful final reply', () => {
    expect(select([page, updated])).toBe(updated);
  });

  it('does not jump to latest for history opened without a Stage send or for an unrelated SSE task', () => {
    expect(selectPageRevision(page, undefined, [parent], [updated])).toBeUndefined();
    expect(select([{ ...updated, id: 'dlv:elsewhere', taskId: 'elsewhere', version: 3 }])).toBeUndefined();
  });

  it('records only a real admitted revise task referring to the displayed immutable version', () => {
    expect(rememberPageRevision(page, { ...parent, pageReference: { ...reference, action: 'read' } })).toBeUndefined();
    expect(rememberPageRevision(page, { ...parent, pageReference: undefined })).toBeUndefined();
    expect(rememberPageRevision(page, { ...parent, pageReference: { ...reference, id: 'different' } })).toBeUndefined();
    expect(rememberPageRevision(page, { ...parent, pageReference: { ...reference, version: 2 } })).toBeUndefined();
    expect(rememberPageRevision(page, { ...parent, pageReference: { ...reference, rootId: 'other' } })).toBeUndefined();
  });

  it('selects only a direct authorized child of this sent parent and this reference', () => {
    const child = { taskId: 'child', parentTaskId: parent.taskId, pageReference: reference };
    const childPage = { ...updated, taskId: child.taskId, id: 'dlv:child' };
    expect(select([childPage], [parent], [child])).toBe(childPage);
    expect(select([childPage], [parent], [{ ...child, parentTaskId: 'unrelated' }])).toBeUndefined();
    expect(select([childPage], [parent], [{ ...child, pageReference: { ...reference, action: 'read' } }])).toBeUndefined();
    expect(select([childPage], [parent], [{ ...child, pageReference: undefined }])).toBeUndefined();
    expect(select([childPage], [parent], [{ ...child, messageRecalledAt: '2026-11-03T10:00:00Z' }])).toBeUndefined();
  });

  it('rejects wrong roots, group scopes, unpublished candidates, recalled turns and stale versions', () => {
    expect(select([{ ...updated, rootId: 'other' }])).toBeUndefined();
    expect(select([{ ...updated, groupId: 'other-group' }])).toBeUndefined();
    expect(select([{ ...updated, page: undefined, excluded: undefined }])).toBeUndefined();
    expect(select([{ ...updated, excluded: true }])).toBeUndefined();
    expect(select([{ ...updated, version: 1 }])).toBeUndefined();
    expect(select([updated], [{ ...parent, messageRecalledAt: '2026-11-03T10:00:00Z' }])).toBeUndefined();
  });

  it('follows group publication only within the frozen reference group', () => {
    const groupPage = { ...page, groupId: 'group' };
    const groupParent = { ...parent, pageReference: { ...reference, groupId: 'group' } };
    const groupUpdate = { ...updated, groupId: 'group' };
    const turn = rememberPageRevision(groupPage, groupParent);
    expect(selectPageRevision(groupPage, turn, [groupParent], [groupUpdate])).toBe(groupUpdate);
    expect(rememberPageRevision(groupPage, parent)).toBeUndefined();
    expect(selectPageRevision(groupPage, turn, [parent], [groupUpdate])).toBeUndefined();
  });

  it('chooses the highest version from this turn, not a newer unrelated publication', () => {
    const later = { ...updated, id: 'dlv:third', version: 3 };
    const unrelated = { ...later, id: 'dlv:fourth', version: 4, taskId: 'elsewhere' };
    expect(select([later, unrelated, updated])).toBe(later);
  });

  it('does not replay a tracked update after it is displayed or after a different root is opened', () => {
    const tracked = rememberPageRevision(page, parent);
    expect(selectPageRevision(updated, tracked, [parent], [updated])).toBeUndefined();
    expect(selectPageRevision({ ...page, rootId: 'another' }, tracked, [parent], [updated])).toBeUndefined();
  });
});
