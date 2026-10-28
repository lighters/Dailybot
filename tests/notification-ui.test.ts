import { describe, expect, it } from 'vitest';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import type { NotificationRecord } from '../src/notifications/service';
import { RoutineEntry } from '../web/src/BotDetails';
import { NotificationSettingsView } from '../web/src/NotificationSettings';
import { settingsSectionFromHash } from '../web/src/settings-hash';
import { Sidebar } from '../web/src/Sidebar';
import { botFromOpenHash } from '../web/src/shell';
import { clientLine, deliveryLabel } from '../web/src/notification-view';

const bot: BotDefinition = {
  botId: 'b1', ownerId: 'owner', name: '下班助手', purpose: '提醒下班', profileVersion: 1, status: 'active',
  pinned: false, hidden: false, isMain: false, color: '#3b6fe0', createdAt: '2026-10-19T00:00:00Z', updatedAt: '2026-10-19T00:00:00Z',
};
const record: NotificationRecord = {
  id: 'routine:t1', kind: 'routine', botId: 'b1', taskId: 't1', title: '下班助手 · 下班提醒', body: '该下班了',
  status: 'sent', createdAt: '2026-10-20T10:00:00Z', updatedAt: '2026-10-20T10:00:05Z',
};

describe('notification states', () => {
  it('keeps run, delivery and read state apart in one line', () => {
    expect(deliveryLabel({ status: 'sent' })).toBe('系统通知已发出 · 未查看');
    expect(deliveryLabel({ status: 'failed', reason: 'permission-denied', seenAt: 'x' }))
      .toBe('系统通知未发出（系统通知已关闭） · 已查看');
    expect(deliveryLabel({ status: 'pending' })).toBe('等待 Mac 客户端发出通知 · 未查看');
    // Read before the client came for it: it will not be shown, so it does not say it is waiting to be.
    expect(deliveryLabel({ status: 'pending', seenAt: 'x' })).toBe('没有弹出通知（已在应用里看到） · 已查看');
    expect(deliveryLabel({ status: 'skipped', reason: 'stale' })).toContain('客户端离开超过 12 小时');
    // A test notification has no chat to read, so it has no read state.
    expect(deliveryLabel({ kind: 'test', status: 'sent' })).toBe('系统通知已发出');
  });

  it('says what happens to results when the client is gone or notifications are off', () => {
    expect(clientLine(undefined)).toMatchObject({ warn: true });
    expect(clientLine(undefined).text).toContain('结果在聊天里显示为未读');
    expect(clientLine({ permission: 'denied', connected: true }).text).toContain('只会在聊天里显示为未读');
    expect(clientLine({ permission: 'granted', connected: true })).toMatchObject({ warn: false });
    expect(clientLine({ permission: 'unknown', connected: true })).toEqual({
      text: '客户端读不到 macOS 的通知权限。计划结果会交给系统弹出；如果一直没看到通知，请在系统设置里检查 Dailybot 的通知。',
      warn: false,
    });
  });

  it('shows the plan card with its last delivery', () => {
    const routine = { id: 'r1', name: '下班提醒', prompt: '提醒我下班', paused: false, revision: 1, scheduleLabel: '每天 18:00' };
    const html = renderToStaticMarkup(createElement(RoutineEntry, {
      routine, delivery: { status: 'failed', reason: 'permission-denied' }, disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
    }));
    expect(html).toContain('上次结果：系统通知未发出（系统通知已关闭） · 未查看');
    expect(html).toContain('panel-row-warning');
    // R5-07: when it last ran and how it ended lead the same line; a run still going says nothing here.
    const ran = (status: 'succeeded' | 'failed' | 'running') => renderToStaticMarkup(createElement(RoutineEntry, {
      routine, delivery: { status: 'sent' }, disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
      lastTask: {
        taskId: 't', runId: 't', botId: 'b', revision: 1, prompt: '提醒我下班', history: [], phase: '', status, maxRequests: 12, delayMs: 0,
        botSnapshot: { botId: 'b', ownerId: 'o', name: 'B', purpose: '', profileVersion: 1, status: 'active', pinned: false,
          hidden: false, isMain: false, color: '#000', createdAt: '2026-10-26T10:00:00Z', updatedAt: '2026-10-26T10:00:00Z' },
        createdAt: '2026-10-26T10:00:00Z', updatedAt: '2026-10-26T10:00:30Z',
      },
    }));
    expect(ran('succeeded')).toMatch(/上次结果：10月26日\u00a018:00\u00a0完成 · 系统通知已发出/u);
    expect(ran('failed')).toMatch(/panel-row-warning">上次结果：10月26日\u00a018:00\u00a0未完成 · /u);
    expect(ran('running')).not.toMatch(/上次结果：10月26日/u);
  });

  it('shows the end date of a plan, and when it paused at that date, how to bring it back', () => {
    const routine = {
      id: 'r2', name: '日报提醒', prompt: '提醒我写日报', paused: true, revision: 3, scheduleLabel: '每天 18:00', until: '2026-10-31',
      lastError: '已到截止日期 2026-10-31，计划已自动暂停',
    };
    const html = renderToStaticMarkup(createElement(RoutineEntry, { routine, disabled: false, onToggle() {}, onEdit() {}, onDelete() {} }));
    expect(html).toContain('截止 2026-10-31');
    expect(html).toContain('已到截止日期 2026-10-31，计划已自动暂停；修改截止日期后可以恢复');
    expect(html).not.toContain('上次运行未完成');
  });

  it('a plan that paused itself shows the reason it gave, not a generic failure line', () => {
    const reason = '连续 3 次没有完成，计划已暂停；打开最近一次运行查看原因，处理后再恢复';
    const routine = {
      id: 'r3', name: '项目晨报', prompt: '出晨报', paused: true, revision: 5, scheduleLabel: '每天 09:00', lastError: reason,
    };
    const html = renderToStaticMarkup(createElement(RoutineEntry, { routine, disabled: false, onToggle() {}, onEdit() {}, onDelete() {} }));
    expect(html).toContain(reason);
    expect(html).not.toContain('上次运行未完成');
  });

  it('a plan waiting for budget says it will run once budget is back, not that its last run failed', () => {
    const routine = {
      id: 'r4', name: '项目晨报', prompt: '出晨报', paused: false, revision: 2, scheduleLabel: '每天 09:00',
      lastError: '等待每日模型预算恢复',
    };
    const html = renderToStaticMarkup(createElement(RoutineEntry, { routine, disabled: false, onToggle() {}, onEdit() {}, onDelete() {} }));
    expect(html).toContain('等待可用预算');
    expect(html).toContain('预算恢复后会补跑一次');
    expect(html).not.toContain('上次运行未完成');
  });

  it('marks a Bot with unread plan results in the sidebar', () => {
    const props = {
      bots: [bot], activity: {}, selected: '', open: false, showAll: false,
      status: { text: '模拟模式', tone: 'simulation' as const }, onSelect() {}, onCreate() {}, onOpenSettings() {},
      resultsOpen: false, unreadResults: 0, onOpenResults() {}, onBotAction: async () => {},
      pendingPanelOpen: false, pendingCount: 0, onOpenPending() {}, goalsOpen: false, onOpenGoals() {},
      expanded: false, onToggleExpanded() {}, onCreateGroup() {}, searchRef: createRef<HTMLInputElement>(), mac: true,
    };
    const unread = renderToStaticMarkup(createElement(Sidebar, { ...props, unseen: { b1: 2 } }));
    expect(unread).toContain('aria-label="打开 下班助手，专业助手，提醒下班，2 条未查看的计划结果"');
    expect(unread).toContain('bot-unread');
    const read = renderToStaticMarkup(createElement(Sidebar, { ...props, unseen: {} }));
    expect(read).not.toContain('bot-unread');
  });

  it('starts with a collapsed rail and offers to expand it for full names', () => {
    const props = {
      bots: [bot], activity: {}, unseen: {}, selected: '', open: false, showAll: false,
      status: { text: '模拟模式', tone: 'simulation' as const }, onSelect() {}, onCreate() {}, onOpenSettings() {},
      resultsOpen: false, unreadResults: 0, onOpenResults() {}, onBotAction: async () => {},
      pendingPanelOpen: false, pendingCount: 0, onOpenPending() {}, goalsOpen: false, onOpenGoals() {},
      expanded: false, onToggleExpanded() {}, onCreateGroup() {}, searchRef: createRef<HTMLInputElement>(), mac: true,
    };
    const html = renderToStaticMarkup(createElement(Sidebar, props));
    expect(html).toContain('aria-label="展开助手列表"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain('class="sidebar  expanded"');
    expect(html).not.toContain('rail-label');
  });

  it('finds assistants by name or role, ignoring case and spaces, and always keeps the main assistant', async () => {
    const { matchingBots } = await import('../web/src/bot-list');
    const list = [
      { botId: 'm', name: 'Daily', purpose: '主助手', isMain: true },
      { botId: 'a', name: '会议助手', purpose: '整理纪要', isMain: false },
      { botId: 'b', name: 'Report Bot', purpose: '每天 9:00 生成晨报', isMain: false },
    ];
    const names = { m: 'Daily', a: '会议助手', b: 'Report Bot' };
    expect(matchingBots(list, names, '').map(b => b.botId)).toEqual(['m', 'a', 'b']);
    expect(matchingBots(list, names, '纪要').map(b => b.botId)).toEqual(['m', 'a']);
    expect(matchingBots(list, names, 'reportbot').map(b => b.botId)).toEqual(['m', 'b']);
    expect(matchingBots(list, names, '晨 报').map(b => b.botId)).toEqual(['m', 'b']);
    expect(matchingBots(list, names, '不存在').map(b => b.botId)).toEqual(['m']);
  });

  it('shows the assistant search where names are shown: the phone drawer', () => {
    const props = {
      bots: [bot], activity: {}, unseen: {}, selected: '', showAll: false,
      status: { text: '模拟模式', tone: 'simulation' as const }, onSelect() {}, onCreate() {}, onOpenSettings() {},
      resultsOpen: false, unreadResults: 0, onOpenResults() {}, onBotAction: async () => {},
      pendingPanelOpen: false, pendingCount: 0, onOpenPending() {}, goalsOpen: false, onOpenGoals() {},
      expanded: false, onToggleExpanded() {}, onCreateGroup() {}, searchRef: createRef<HTMLInputElement>(), mac: true,
    };
    expect(renderToStaticMarkup(createElement(Sidebar, { ...props, open: true }))).toContain('aria-label="搜索助手"');
    expect(renderToStaticMarkup(createElement(Sidebar, { ...props, open: false }))).not.toContain('aria-label="搜索助手"');
  });

  it('opens the notifications section and a chat from the address hash', () => {
    expect(settingsSectionFromHash('#settings/notifications')).toBe('notifications');
    const id = '3f2b8c1e-5d4a-4b6f-9e2d-1a2b3c4d5e6f';
    expect(botFromOpenHash(`#open/${id}`)).toBe(id);
    expect(botFromOpenHash('#open/')).toBeUndefined();
    // Any site can link to the host with a hash; only a Bot id may reach a request path.
    expect(botFromOpenHash('#open/..%2Fnotifications%2Fclaim%3F')).toBeUndefined();
    expect(botFromOpenHash(`#open/${id}%2Farchive%3F`)).toBeUndefined();
    expect(botFromOpenHash('#open/%')).toBeUndefined();
    expect(botFromOpenHash('#settings/general')).toBeUndefined();
  });
});

describe('notification settings', () => {
  const base = { desktop: true, testing: false, error: '', onTest() {} };

  it('shows the permission, a test button and the recent deliveries', () => {
    const html = renderToStaticMarkup(createElement(NotificationSettingsView, {
      ...base, status: { client: { permission: 'granted', connected: true }, recent: [record] },
    }));
    expect(html).toContain('已允许');
    expect(html).toContain('发送测试通知');
    expect(html).toContain('下班助手 · 下班提醒');
    expect(html).toContain('系统通知已发出 · 未查看');
    expect(html).not.toContain('notification-settings');
  });

  it('offers the system settings when notifications are off', () => {
    const html = renderToStaticMarkup(createElement(NotificationSettingsView, {
      ...base, status: { client: { permission: 'denied', connected: true }, recent: [] },
    }));
    expect(html).toContain('系统通知已关闭');
    expect(html).toContain('href="dailybot-client://notification-settings"');
    expect(html).toContain('还没有通知');
  });

  it('offers the system settings when the client cannot read the permission', () => {
    const html = renderToStaticMarkup(createElement(NotificationSettingsView, {
      ...base, status: { client: { permission: 'unknown', connected: true }, recent: [] },
    }));
    expect(html).toContain('客户端读不到 macOS 的通知权限');
    expect(html).toContain('href="dailybot-client://notification-settings"');
  });

  it('in a browser explains that only the Mac client shows notifications and offers no client link', () => {
    const html = renderToStaticMarkup(createElement(NotificationSettingsView, {
      ...base, desktop: false, status: { client: { permission: 'denied', connected: true }, recent: [] },
    }));
    expect(html).toContain('系统通知由这台电脑上的 Mac 客户端发出');
    expect(html).not.toContain('dailybot-client://');
  });
});
