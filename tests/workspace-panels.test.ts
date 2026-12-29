import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { PendingItem } from '../src/tasks/pending';
import { SidePanel } from '../web/src/SidePanel';
import { BotDetails } from '../web/src/BotDetails';
import { GroupDetails } from '../web/src/GroupDetails';
import type { BotDefinition } from '../src/contracts/domain';
import { PendingPanel } from '../web/src/PendingPanel';

const item: PendingItem = {
  kind: 'proposal', id: 'proposal', taskId: 'task', botId: 'daily', label: '计划',
  summary: '把项目简报按周准备好？', createdAt: '2026-11-05T01:10:00Z',
};

test('a pending card explicitly returns to its original chat and exposes no decision action', () => {
  const html = renderToStaticMarkup(createElement(PendingPanel, { items: [item], bots: [], groups: [], onOpen() {} }));
  expect(html).toContain('等你决定');
  expect(html).toContain('回到原聊天');
  expect(html).toContain(item.summary);
  expect(html).toContain('计划 · ');
  expect(html.match(/<button /gu)).toHaveLength(1);
  expect(html).not.toMatch(/>确认<|>拒绝<|>修改</u);
});

test('a blocked watch links to the original plan without presenting a chat action', () => {
  const pending: PendingItem = {
    id: 'fault', botId: 'b', kind: 'routine', routineId: 'p', label: 'Gitee · #I987',
    summary: '项目进度 · 拒绝访问', createdAt: item.createdAt,
  };
  const html = renderToStaticMarkup(createElement(PendingPanel, { items: [pending], bots: [], groups: [], onOpen() {} }));
  expect(html).toContain('计划已暂停');
  expect(html).toContain('查看原计划');
  expect(html.slice(html.indexOf('<button'))).not.toContain('回到原聊天');
  expect(html.match(/<button /gu)).toHaveLength(1);
});

const host: BotDefinition = {
  botId: 'daily', ownerId: 'owner', name: 'Daily', purpose: '主助手', profileVersion: 1, status: 'active',
  pinned: false, hidden: false, isMain: true, color: '#36d6bf', createdAt: item.createdAt, updatedAt: item.createdAt,
};

test('group editing stays once beside its identity while the panel title and close stay in the header', () => {
  const member = { ...host, botId: 'meeting', name: '会议助手', isMain: false };
  const group = {
    group: {
      groupId: 'group', ownerId: 'owner', name: '项目周会', hostBotId: host.botId, memberBotIds: [member.botId],
      revision: 1, status: 'active' as const, createdAt: item.createdAt, updatedAt: item.createdAt,
    },
    host, members: [member],
  };
  const html = renderToStaticMarkup(createElement(SidePanel, {
    section: 'group', onClose() {},
    actions: createElement('button', { 'aria-label': '编辑群聊', disabled: true }, '旧编辑图标'),
    children: createElement(GroupDetails, {
      view: group, bots: [host, member], runs: [], busy: false, onChange() {}, onArchive() {}, onOpenTask() {},
    }),
  }));
  expect(html.match(/class="panel-title"/gu)).toHaveLength(1);
  expect(html).toContain('class="panel-title">群聊详情</h2>');
  expect(html.match(/class="panel-name"/gu)).toHaveLength(1);
  const header = html.slice(html.indexOf('class="panel-top"'), html.indexOf('class="panel-scroll"'));
  expect(header).not.toContain('编辑群聊');
  const profile = html.slice(html.indexOf('class="panel-profile"'), html.indexOf('</section>'));
  expect(profile).toContain('aria-label="编辑群聊"');
  expect(profile).toContain('disabled=""');
  expect(profile).toContain('>编辑</button>');
  expect(html.match(/aria-label="编辑群聊"/gu)).toHaveLength(1);
});

test('assistant editing appears once beside its identity with a distinct panel destination title', () => {
  const html = renderToStaticMarkup(createElement(SidePanel, {
    section: 'assistant', onClose() {},
    actions: createElement('button', { 'aria-label': '编辑助手' }, '旧编辑图标'),
    children: createElement(BotDetails, { bot: host, tasks: [], onCancelTask() {} }),
  }));
  expect(html.match(/class="panel-title"/gu)).toHaveLength(1);
  expect(html).toContain('class="panel-title">助手详情</h2>');
  expect(html.match(/class="panel-name"/gu)).toHaveLength(1);
  const header = html.slice(html.indexOf('class="panel-top"'), html.indexOf('class="panel-scroll"'));
  expect(header).not.toContain('编辑助手');
  const profile = html.slice(html.indexOf('class="panel-profile"'), html.indexOf('</section>'));
  expect(profile).toContain('aria-label="编辑助手"');
  expect(profile).toContain('>编辑</button>');
  expect(html.match(/aria-label="编辑助手"/gu)).toHaveLength(1);
});
