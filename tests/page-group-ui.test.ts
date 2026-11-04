import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Deliverable } from '../src/contracts/deliverable';
import type { PageDetail } from '../src/contracts/pages';
import type { BotDefinition } from '../src/contracts/domain';
import type { GroupListing } from '../src/contracts/group-chat';
import {
  GroupConversation, GroupReplyContent, groupPageMessages, groupPageProjection,
} from '../web/src/GroupConversation';
import { groupMessage, groupSendAttempt, restoreGroupDraft, type GroupDraft } from '../web/src/group-composer';

const page: Deliverable = {
  id: 'dlv:group-page', rootId: 'dlv:group-page', taskId: 'group-page', botId: 'writer', groupId: 'group',
  title: '群文档', version: 1, createdAt: '2026-11-03T09:00:00Z',
  page: { content: '# 文档正文\n\n明确发布的内容', simulated: false },
};
const detail: PageDetail = { deliverable: page, content: page.page!.content, simulated: false, versions: [page] };
const noop = () => {};

function reply(pages: Deliverable[], taskId = page.taskId, savable = true) {
  return renderToStaticMarkup(createElement(GroupReplyContent, {
    content: '普通回复全文', taskId, pages, savable, busy: false, onOpen: noop, onSave: noop, onReply: noop,
  }));
}

const host: BotDefinition = {
  botId: 'main', ownerId: 'owner', name: 'Daily', purpose: '主持', profileVersion: 1, status: 'active', pinned: false,
  hidden: false, isMain: true, color: '#168a83', createdAt: page.createdAt, updatedAt: page.createdAt,
};
const listing: GroupListing = {
  host, members: [], group: {
    groupId: 'group', ownerId: 'owner', name: '合成群', hostBotId: host.botId, memberBotIds: ['writer'],
    status: 'active', revision: 1, createdAt: page.createdAt, updatedAt: page.createdAt,
  },
};
function conversation(pageDetail?: PageDetail) {
  return renderToStaticMarkup(createElement(GroupConversation, {
    listing, tick: 0, onChanged: noop, onError: noop, computerLocal: true,
    onDecideCommand: async () => {}, onStopCommand: async () => {},
    pageDetail, onOpenPage: noop, onClosePage: noop, onExportPage: async () => {},
  }));
}

describe('group Page rendering', () => {
  it('keeps one original composer below Stage and makes the mounted message pane inert', () => {
    const html = conversation(detail);
    expect(html).toContain('class="page-stage"');
    expect(html).toContain('aria-hidden="true" inert="" style="visibility:hidden"');
    expect(html.match(/<textarea /gu)).toHaveLength(1);
    expect(html).toContain('aria-label="给群聊发消息"');
    expect(html).not.toContain('继续修改成果');
    expect(html.indexOf('class="page-stage"')).toBeLessThan(html.indexOf('class="composer-area page-dock"'));
    const closed = conversation();
    expect(closed).not.toContain('class="page-stage"');
    expect(closed).not.toContain('visibility:hidden');
    expect(closed.match(/<textarea /gu)).toHaveLength(1);
    expect(conversation({ ...detail, deliverable: { ...page, groupId: 'other' } })).not.toContain('class="page-stage"');
  });
  it('keeps the independent delivery explanation before Page without legacy actions', () => {
    const html = reply([page]);
    expect(html).toContain('class="page-card"');
    expect(html).toContain('明确发布的内容');
    expect(html).toContain('普通回复全文');
    expect(html.indexOf('普通回复全文')).toBeLessThan(html.indexOf('class="page-card"'));
    expect(html).not.toMatch(/保存为成果|继续修改|message-actions/);
  });

  it('retains ordinary reply, copy/reply actions and save for legacy candidates', () => {
    const html = reply([{ ...page, page: undefined, excluded: true }]);
    expect(html).toContain('普通回复全文');
    expect(html).toContain('保存为成果');
    expect(html).toContain('message-actions');
    expect(html).not.toContain('page-card');
  });

  it('turns saved legacy replies into Page and opens the latest root version from updated cards', () => {
    const legacy = { ...page, page: undefined, excluded: false };
    const newer = { ...legacy, id: 'dlv:new', taskId: 'new', version: 2, previousId: page.id };
    const html = reply([legacy, newer]);
    expect(html).toContain('下方已更新');
    expect(html).not.toContain('普通回复全文');
    expect(html).not.toContain('保存为成果');
    expect(groupPageProjection(page.taskId, [legacy, newer])?.latest).toEqual(newer);
    expect(reply([legacy])).toContain('普通回复全文');
    expect(reply([legacy])).not.toContain('message-actions');
  });

  it('projects a persisted Page even without a final assistant reply, without duplicating an existing reply', () => {
    const messages = groupPageMessages([], [page]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: 'assistant', taskId: page.taskId, content: page.page!.content });
    expect(groupPageMessages(messages, [page])).toEqual(messages);
    expect(reply([page], messages[0].taskId, false)).toContain('page-card');
  });
});

describe('group Page reference payload', () => {
  const draft: GroupDraft = { content: '阅读这份文档', mentions: [] };
  const reference = { id: detail.deliverable.id, version: detail.deliverable.version };

  it('attaches the active Page without inserting author mentions or legacy revision fields', () => {
    expect(groupMessage(draft, [], reference)).toEqual({ content: draft.content, mentions: [], pageReference: reference });
    const revise = groupMessage({ ...draft, content: '修改标题' }, [], reference);
    expect(revise.mentions).toEqual([]);
    expect(revise).not.toHaveProperty('revisionOf');
  });

  it('retains mention order, quote and attachments alongside the Page reference', () => {
    const mentioned: GroupDraft = {
      content: '@乙 @甲 阅读', mentions: [
        { botId: 'b', name: '乙', start: 0, end: 2 }, { botId: 'a', name: '甲', start: 3, end: 5 },
      ], quote: { id: 'quote', role: 'user', content: '原引用' },
    };
    const message = {
      ...groupMessage(mentioned, [{ botId: 'a', name: '甲' }, { botId: 'b', name: '乙' }], reference),
      attachmentIds: ['attachment'],
    };
    expect(message).toMatchObject({ mentions: ['b', 'a'], quoteMessageId: 'quote', pageReference: reference });
    const frozen = JSON.stringify(groupSendAttempt(message, null, 'original').payload);
    expect(groupSendAttempt(message, frozen, 'new').current).toBe(true);
    expect(groupSendAttempt(message, frozen, 'new').payload.attachmentIds).toEqual(['attachment']);
  });

  it('includes Page id/version in the pending fingerprint and retains the frozen payload', () => {
    const message = groupMessage(draft, [], reference);
    const frozen = JSON.stringify(groupSendAttempt(message, null, 'original').payload);
    expect(groupSendAttempt(message, frozen, 'new').current).toBe(true);
    for (const next of [undefined, { ...reference, version: 2 }, { ...reference, id: 'other' }]) {
      const attempt = groupSendAttempt(groupMessage(draft, [], next), frozen, 'new');
      expect(attempt.current).toBe(false);
      expect(attempt.payload.pageReference).toEqual(reference);
    }
  });

  it('restoring a draft does not revive its old Page reference after refresh or group switch', () => {
    const restored = restoreGroupDraft(JSON.stringify({ ...draft, pageReference: reference }));
    expect(groupMessage(restored, [])).toEqual({ content: draft.content, mentions: [] });
    expect(() => groupSendAttempt(undefined, JSON.stringify({
      content: '读取', mentions: [], requestId: 'broken', pageReference: { id: page.id, version: '1' },
    }), 'new')).toThrow('待发送');
  });
});
