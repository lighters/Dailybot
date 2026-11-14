import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { PANEL_SECTIONS } from '../web/src/panel';
import { Header } from '../web/src/Header';
import { RailNewMenu, Sidebar } from '../web/src/Sidebar';
import { SidePanel } from '../web/src/SidePanel';
import { PendingPanel } from '../web/src/PendingPanel';
import { GoalsPanel } from '../web/src/GoalsPanel';
import type { Goal, GoalStatus } from '../src/contracts/goals';
import { BotDetails } from '../web/src/BotDetails';
import { GroupDetails } from '../web/src/GroupDetails';
import { GroupConversation } from '../web/src/GroupConversation';
import type { GroupChat } from '../src/contracts/group-chat';
import { SETTINGS_SECTIONS } from '../web/src/SettingsDialog';
import { PermissionsView } from '../web/src/PermissionsSettings';
import { ChatMessages } from '../web/src/ChatMessages';
import { SimulationStrip } from '../web/src/ModelStatusNote';
import {
  CONNECT_TOAST_MS,
  ConnectModelDialog,
  connectToastText,
  formatVerifyError,
  maskApiKeyPreview,
  RECOMMENDED_PROVIDERS,
  TESTING_HELPER_TEXT,
  VERIFY_OTHER_ERROR_COPY,
} from '../web/src/ConnectModelDialog';
import type { ChatMessage, TaskRecord } from '../src/contracts/domain';

const bot: BotDefinition = {
  botId: 'main', ownerId: 'o', name: 'Daily', purpose: '你的主助手', profileVersion: 1, status: 'active', pinned: false,
  hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z',
};
const noop = () => {};
const buttons = (html: string) => html.match(/<button[^>]*>.*?<\/button>/gu) ?? [];
const text = (button: string) => button.replace(/<[^>]+>/gu, '').trim();
const rail = (extra: object = {}) => renderToStaticMarkup(createElement(Sidebar, {
  bots: [bot], activity: {}, unseen: {}, selected: 'main', open: false, showAll: false,
  status: { text: '模拟模式', tone: 'simulation' as const }, onSelect: noop, onCreate: noop, onOpenSettings: noop,
  resultsOpen: false, unreadResults: 0, onOpenResults: noop, onBotAction: async () => {},
  pendingPanelOpen: false, pendingCount: 0, onOpenPending: noop, goalsOpen: false, onOpenGoals: noop,
  expanded: false, onToggleExpanded() {}, onCreateGroup() {}, searchRef: createRef<HTMLInputElement>(), mac: true, ...extra,
}));
const page = (extra: object = {}) =>
  renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], onCancelTask: noop, ...extra }));

// Direction C (2026-10-21, after Grok Bot): the chat header carries only the assistant's identity, its name opens
// the assistant's page, and the cross-assistant 成果 lives in the rail. These rules keep the header free of
// tool buttons and every destination behind exactly one control (Design.md 入口清单).
describe('panel sections are one list', () => {
  it('has unique ids and titles, and each names the one control that opens it', () => {
    expect(new Set(PANEL_SECTIONS.map(section => section.id)).size).toBe(PANEL_SECTIONS.length);
    expect(new Set(PANEL_SECTIONS.map(section => section.title)).size).toBe(PANEL_SECTIONS.length);
    for (const section of PANEL_SECTIONS) expect(section.entry).toMatch(/^\.[a-z-]+$/u);
  });

  it('matches the 入口清单 in Design.md, so the document cannot drift from the code', () => {
    const design = readFileSync('Design.md', 'utf8');
    const inventory = design.slice(design.indexOf('## 入口清单'));
    for (const section of PANEL_SECTIONS) {
      expect(inventory).toContain(`| ${section.title} |`);
      expect(inventory).toContain(`\`${section.entry}\``);
    }
  });
});

describe('settings sections are one list', () => {
  it('matches the 设置分区 table in Design.md, in order', () => {
    const design = readFileSync('Design.md', 'utf8');
    const inventory = design.slice(design.indexOf('| 设置分区 | 用途 |'), design.indexOf('## 电脑和手机'));
    const rows = [...inventory.matchAll(/^\| ([^|]+) \| /gmu)].map(match => match[1]!.trim()).slice(1);
    expect(rows).toEqual(SETTINGS_SECTIONS.map(section => section.label));
  });

  // 权限 is the overview and the place to revoke; granting stays in 助手详情 → 能力, so it opens nothing else.
  it('keeps 权限 free of grant controls and of a second way into the assistant page', () => {
    const html = renderToStaticMarkup(createElement(PermissionsView, {
      overview: {
        bots: [{
          botId: 'main', name: 'Daily', isMain: true, web: { on: true, revision: 2 },
          connectors: [{
            connectorId: 'demo', name: 'Demo', resourceLabel: '仓库', status: 'connected', resources: ['acme/widgets'],
            titles: {}, writable: ['acme/widgets'],
          }],
          skills: { revision: 1, items: [{ skillId: 's1', name: '周报' }] },
        }],
        computer: { execution: 'ask', local: true },
      },
      busy: undefined, status: '', error: '', onRevoke: noop,
    }));
    const labels = buttons(html).map(button => text(button));
    expect(labels).toEqual(['撤销', '撤销', '撤销', '关闭']);
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('bot-heading');
  });
});

describe('header', () => {
  it('holds only the menu and the assistant identity, which opens the assistant page', () => {
    const html = renderToStaticMarkup(createElement(Header, { bot, onOpenAssistant: noop, onMenu: noop }));
    expect(buttons(html).map(button => /aria-label="([^"]+)"/u.exec(button)?.[1] ?? 'bot-heading')).toEqual(['打开 Bot 列表', 'bot-heading']);
    expect(html).toContain('class="bot-heading conversation-identity"');
    expect(text(buttons(html)[1]!)).toContain('Daily');
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('header-entry');
  });

  it('presses the identity only while the assistant page is open', () => {
    const open = renderToStaticMarkup(createElement(Header, { bot, section: 'assistant', onOpenAssistant: noop, onMenu: noop }));
    expect(buttons(open).filter(button => button.includes('aria-pressed="true"')).map(text)).toHaveLength(1);
    const results = renderToStaticMarkup(createElement(Header, { bot, section: 'results', onOpenAssistant: noop, onMenu: noop }));
    expect(results).not.toContain('aria-pressed="true"');
  });
});

describe('rail', () => {
  it('has one 成果 item among the global items, pressed while 成果 is open, dotted while plan results are unread', () => {
    const closed = rail();
    const items = buttons(closed).filter(button => button.includes('rail-results'));
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('aria-label="成果"');
    expect(items[0]).toContain('aria-pressed="false"');
    expect(closed).not.toContain('rail-unread');
    expect(buttons(rail({ resultsOpen: true })).find(button => button.includes('rail-results'))).toContain('aria-pressed="true"');
    const unread = rail({ unreadResults: 2 });
    expect(unread).toContain('rail-unread');
    expect(unread).toContain('aria-label="成果，2 条未查看的计划结果"');
  });
});

describe('side panel', () => {
  it('is one aside with one visible panel title and one close for every destination', () => {
    const results = renderToStaticMarkup(createElement(SidePanel, {
      section: 'results', onClose: noop, children: createElement('p', null, '内容'),
    }));
    expect(results.match(/<aside/gu)).toHaveLength(1);
    expect(results).toContain('aria-label="成果"');
    expect(results).toContain('<h2 class="panel-title">成果</h2>');
    expect(buttons(results).filter(button => button.includes('aria-label="关闭面板"'))).toHaveLength(1);
    expect(results).not.toContain('<nav');
    const assistant = renderToStaticMarkup(createElement(SidePanel, {
      section: 'assistant', onClose: noop, children: createElement('p', null, '内容'),
    }));
    expect(assistant).toContain('aria-label="助手详情"');
    expect(assistant).toContain('<h2 class="panel-title">助手详情</h2>');
    expect(assistant.match(/<h2 /gu)).toHaveLength(1);
    expect(assistant).toContain('class="side-panel"');
    for (const spec of PANEL_SECTIONS) {
      const html = renderToStaticMarkup(createElement(SidePanel, {
        section: spec.id, onClose: noop, children: createElement('p', null, '内容'),
      }));
      expect(html.match(/class="panel-title"/gu)).toHaveLength(1);
      expect(html).toContain(`class="panel-title">${spec.title}</h2>`);
      expect(buttons(html).filter(button => button.includes('aria-label="关闭面板"'))).toHaveLength(1);
    }
    expect(results).toContain('class="side-panel"');
  });
});

describe('assistant page', () => {
  it('is one page in a fixed order with no tab bar: identity, 责任摘要, 计划, 资料, 能力, 最近运行', () => {
    const html = page();
    const order = ['panel-profile', '>责任摘要<', '>计划<', '>资料<', '>能力<', '>最近运行<'].map(mark => html.indexOf(mark));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('aria-label="添加计划"');
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('<aside');
    expect(html).not.toContain('aria-label="返回详情"');
    // The long lists live behind their rows, not on the page.
    expect(html).not.toContain('<h3>工作记录');
    expect(html).toContain('还没有运行记录');
  });

  it('opens a result draft in the plan editor, which returns to the page', () => {
    const html = page({ routineDraft: { name: '周会纪要', prompt: '整理成待办' } });
    expect(html).toContain('添加计划');
    expect(html).toContain('aria-label="返回详情"');
    expect(html).not.toContain('aria-label="添加计划"');
  });
});

// Group chat direction A (2026-10-22): a group's name heads its conversation and opens 群聊详情; the rail lists the
// group once after the assistants; 新建 is one control whose menu holds 新建助手 and 新建群聊.
const member: BotDefinition = { ...bot, botId: 'm1', name: '会议助手', purpose: '整理纪要', isMain: false, color: '#e36f2c' };
const group: GroupChat = {
  groupId: 'g1', ownerId: 'o', name: '发布准备群', hostBotId: 'main', memberBotIds: ['m1'], status: 'active', revision: 1,
  createdAt: '2026-10-22T00:00:00Z', updatedAt: '2026-10-22T00:00:00Z',
};
const groupView = { group, host: bot, members: [member] };

describe('group chat entries', () => {
  it('heads a group conversation with the group name only, which opens 群聊详情', () => {
    const html = renderToStaticMarkup(createElement(Header, { group: groupView, onOpenGroup: noop, onOpenAssistant: noop, onMenu: noop }));
    expect(buttons(html).map(button => /aria-label="([^"]+)"/u.exec(button)?.[1] ?? 'heading')).toEqual(['打开 Bot 列表', 'heading']);
    expect(html).toContain('class="group-heading conversation-identity"');
    expect(html).not.toContain('class="bot-heading conversation-identity"');
    expect(text(buttons(html)[1]!)).toContain('发布准备群');
    const open = renderToStaticMarkup(createElement(Header, {
      group: groupView, section: 'group', onOpenGroup: noop, onOpenAssistant: noop, onMenu: noop,
    }));
    expect(open).toContain('aria-pressed="true"');
  });

  it('lists each group once after the assistants, and 新建 is one menu button', () => {
    const html = rail({ bots: [bot, member], groups: [groupView], selected: 'group:g1' });
    const items = buttons(html).filter(button => button.includes('group-item'));
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('aria-label="打开群聊 发布准备群，2 位成员"');
    expect(items[0]).toContain('aria-current="page"');
    // The open group is where focus goes when the control it should return to has left the rail.
    expect(items[0]).toContain('data-focus-fallback=""');
    expect(html.indexOf('group-item')).toBeGreaterThan(html.indexOf('打开 会议助手'));
    const create = buttons(html).filter(button => button.includes('rail-new'));
    expect(create).toHaveLength(1);
    expect(create[0]).toContain('aria-haspopup="menu"');
    expect(create[0]).toContain('aria-label="新建"');
    expect(html).not.toContain('new-bot');
    const menu = renderToStaticMarkup(createElement(RailNewMenu, { onCreateBot: noop, onCreateGroup: noop }));
    expect(menu.match(/role="menuitem"/gu)).toHaveLength(2);
    expect(menu).toContain('新建助手');
    expect(menu).toContain('新建群聊');
  });

  it('has one group panel title and one group identity in a fixed order without a tab bar', () => {
    const panel = renderToStaticMarkup(createElement(SidePanel, { section: 'group', onClose: noop, children: createElement('p') }));
    expect(panel).toContain('aria-label="群聊详情"');
    expect(panel).toContain('<h2 class="panel-title">群聊详情</h2>');
    expect(panel.match(/<h2 /gu)).toHaveLength(1);
    const html = renderToStaticMarkup(createElement(GroupDetails, {
      view: groupView, bots: [bot, member], runs: [], busy: false, onChange: noop, onArchive: noop, onOpenTask: noop,
    }));
    expect(html).toContain('<strong class="panel-name">发布准备群</strong>');
    const order = ['panel-profile', '>成员<', '>谁在什么时候说话<', '>最近运行<', '归档群聊'].map(mark => html.indexOf(mark));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('添加助手');
    expect(html).toContain('aria-label="移出 会议助手"');
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('aria-label="返回详情"');
  });
});

describe('group composer', () => {
  it('is a combobox over the @ list, collapsed until @ is typed', () => {
    const html = renderToStaticMarkup(createElement(GroupConversation, {
      listing: groupView, tick: 0, onChanged: noop, onError: noop,
      computerLocal: false, onDecideCommand: async () => {}, onStopCommand: async () => {},
    }));
    const field = /<textarea[^>]*>/u.exec(html)?.[0] ?? '';
    expect(field).toContain('role="combobox"');
    expect(field).toContain('aria-expanded="false"');
    expect(field).toContain('aria-autocomplete="list"');
    expect(html).not.toContain('role="listbox"');
  });
});

describe('待处理 (R4-07, direction B)', () => {
  it('is one rail item that names how many cards wait, pressed while its panel is open', () => {
    const items = buttons(rail({ onOpenPending: noop, pendingCount: 3 })).filter(button => button.includes('rail-pending'));
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('aria-label="待处理，3 件"');
    expect(items[0]).toContain('aria-pressed="false"');
    const pressed = buttons(rail({ onOpenPending: noop, pendingPanelOpen: true })).find(b => b.includes('rail-pending'));
    expect(pressed).toContain('aria-pressed="true"');
    expect(buttons(rail({ onOpenPending: noop })).find(b => b.includes('rail-pending'))).toContain('aria-label="待处理"');
  });

  it('lists cards by where they are and opens them there, with no way to decide in the list', () => {
    const html = renderToStaticMarkup(createElement(PendingPanel, {
      items: [{
        kind: 'proposal', id: 'p', botId: 'main', taskId: 't', label: '交办', summary: '交给「会议助手」',
        createdAt: '2026-10-24T00:00:00Z',
      }],
      bots: [bot], groups: [], onOpen: noop,
    }));
    expect(html).toContain('<h3>Daily</h3>');
    expect(buttons(html).map(text)).toEqual([expect.stringContaining('交给「会议助手」')]);
  });

  it('keeps two assistants with the same name apart, one heading for each chat', () => {
    const twin = { ...bot, botId: 'twin', isMain: false };
    const card = (botId: string) => ({
      kind: 'question' as const, id: botId, botId, taskId: botId, label: '提问', summary: '哪一周？', createdAt: '2026-10-24T00:00:00Z',
    });
    const html = renderToStaticMarkup(createElement(PendingPanel, {
      items: [card('main'), card('twin')], bots: [bot, twin], groups: [], onOpen: noop,
    }));
    expect(html.match(/<h3>Daily<\/h3>/gu)).toHaveLength(2);
    expect(buttons(html)).toHaveLength(2);
  });
});

describe('连接一个模型 (F1, direction A)', () => {
  const baseChatProps = (messages: ChatMessage[], tasks: TaskRecord[]) => ({
    bot,
    bots: [bot],
    chat: { bot, messages, tasks },
    taskSteps: {},
    deltas: {},
    onDraft: noop,
    onOpenBot: noop,
    onOpenRoutines: noop,
    onRetry: noop,
    onResend: noop,
    onOpenModels: noop,
    onConfirmProposal: async () => {},
    onDismissProposal: async () => {},
    onCancelTask: noop,
  });

  it('registers real-work onboarding in Design.md while keeping 用量与预算 in SETTINGS_SECTIONS', () => {
    const design = readFileSync('Design.md', 'utf8');
    const onboarding = design.slice(
      design.indexOf('## 入门体验与模型状态'),
      design.indexOf('## 入口清单'),
    );
    expect(onboarding).toContain('让 Daily 开始为你工作');
    expect(onboarding).toContain('连接模型服务');
    expect(onboarding).toContain('稍后设置');
    expect(onboarding).toContain('模拟回复 · 已用真实模型重新回答');
    expect(SETTINGS_SECTIONS.find(s => s.id === 'usage')?.label).toBe('用量与预算');
  });

  it('welcome card and SimulationStrip expose one connect entry at a time and hide strip in normal modes', () => {
    const welcome = renderToStaticMarkup(createElement(ChatMessages, {
      ...baseChatProps([], []),
      mode: 'unconfigured',
      availability: { mode: 'unconfigured', canRun: false },
    }));
    expect(welcome).toContain('让 Daily 开始为你工作');
    expect(welcome).toContain('整理资料、持续跟进，把结果带回这里。');
    expect(welcome).toContain('连接模型服务');
    expect(welcome).toContain('稍后设置');
    expect(welcome).not.toContain('先用模拟模式看看');
    const normalStrip = renderToStaticMarkup(createElement(SimulationStrip, {
      mode: 'unconfigured', onConnect: noop, cardOffersConnect: false,
    }));
    expect(normalStrip).toBe('');
    const stripHidden = renderToStaticMarkup(createElement(SimulationStrip, {
      mode: 'simulation', onConnect: noop, cardOffersConnect: true,
    }));
    expect(buttons(stripHidden)).toHaveLength(0);
    const stripShown = renderToStaticMarkup(createElement(SimulationStrip, {
      mode: 'simulation', onConnect: noop, cardOffersConnect: false,
    }));
    expect(buttons(stripShown).map(text)).toEqual(['连接模型服务']);
  });

  it('simulated reply retains marker when disconnected and shows retry progress or outcome when live', () => {
    const simTask: TaskRecord = {
      taskId: 't-sim', runId: 'r-sim', botId: 'main', prompt: '帮我写周报',
      status: 'succeeded', phase: '模拟回复已保存', revision: 1,
      history: [], maxRequests: 1, delayMs: 0,
      botSnapshot: bot,
      createdAt: '2026-10-28T00:00:00Z', updatedAt: '2026-10-28T00:00:01Z',
    };
    const simMessages: ChatMessage[] = [
      {
        id: 'm-u', botId: 'main', taskId: 't-sim',
        role: 'user', content: '帮我写周报', createdAt: '2026-10-28T00:00:00Z',
      },
      {
        id: 'm-a', botId: 'main', taskId: 't-sim',
        role: 'assistant',
        content: '（模拟回复）Daily现在是模拟模式，没有调用真实模型，所以这不是真实结果。',
        createdAt: '2026-10-28T00:00:01Z',
      },
    ];
    const unconfiguredHtml = renderToStaticMarkup(createElement(ChatMessages, {
      ...baseChatProps(simMessages, [simTask]),
      mode: 'unconfigured',
      availability: { mode: 'unconfigured', canRun: false },
    }));
    expect(unconfiguredHtml).toContain('模拟回复');
    expect(unconfiguredHtml).toContain('连接模型服务');
    expect(unconfiguredHtml).not.toContain('模拟回复 · 已用真实模型重新回答');

    const beforeRetryHtml = renderToStaticMarkup(createElement(ChatMessages, {
      ...baseChatProps(simMessages, [simTask]),
      mode: 'live',
      availability: { mode: 'live', canRun: true },
    }));
    expect(beforeRetryHtml).toContain('用真实模型重新回答');

    const afterHtml = renderToStaticMarkup(createElement(ChatMessages, {
      ...baseChatProps(simMessages, [{ ...simTask, simulationRetryTaskId: 't-real' }, {
        ...simTask, taskId: 't-real', runId: 'r-real', simulationRetryOf: simTask.taskId,
        model: { mode: 'chatgpt', providerId: 'fixture', modelId: 'fixture-1' },
      }]),
      mode: 'live',
    }));
    expect(afterHtml).not.toContain('simulated-connect-button');
    expect(afterHtml).toContain('模拟回复 · 已用真实模型重新回答');
    for (const status of ['queued', 'failed'] as const) {
      const html = renderToStaticMarkup(createElement(ChatMessages, {
        ...baseChatProps(simMessages, [{ ...simTask, simulationRetryTaskId: 't-real' }, {
          ...simTask, taskId: 't-real', runId: 'r-real', status, simulationRetryOf: simTask.taskId,
          model: { mode: 'chatgpt', providerId: 'fixture', modelId: 'fixture-1' },
        }]),
        mode: 'live',
      }));
      expect(html).not.toContain('模拟回复 · 已用真实模型重新回答');
      expect(html).toContain(status === 'queued' ? '正在用真实模型重新回答' : '真实回复未完成');
    }
  });

  it('ConnectModelDialog renders recommended cards in order without price or unavailable free card', () => {
    expect(RECOMMENDED_PROVIDERS.map(p => p.providerId)).toEqual(['deepseek', 'moonshotai-cn']);
    const connections = [
      { providerId: 'moonshotai-cn', label: 'Moonshot AI (China)' },
      { providerId: 'deepseek', label: 'DeepSeek' },
      { providerId: 'qwen-token-plan-cn', label: 'Qwen Token Plan (China)' },
      { providerId: 'openrouter', label: 'OpenRouter' },
    ];
    const html = renderToStaticMarkup(createElement(ConnectModelDialog, {
      initialState: {
        connections,
        free: { available: false, status: 'disconnected' },
      },
      resendTaskId: 't-sim',
      onClose: noop,
      onConnected: noop,
    }));
    expect(html).toContain('连接一个模型');
    expect(html).toContain('连接后 Daily 会用真实模型重新回答你刚才的消息');
    const order = ['DeepSeek', 'Kimi'].map(name => html.indexOf(name));
    expect(order.every(i => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).not.toContain('通义千问');
    expect(html).not.toContain('qwen-token-plan-cn');
    expect(html).not.toContain('免费模型');
    expect(html).not.toContain('元');
    expect(html).not.toContain('免费额度');
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('更多服务（2）');
  });

  it('formats verify errors, masked key preview, and toast copy per spec §4 and §7', () => {
    expect(TESTING_HELPER_TEXT).toBe('发一条很小的测试请求，不计入今日预算');
    expect(VERIFY_OTHER_ERROR_COPY).toBe('{服务名} 没有通过测试，稍后再试。Key 没有保存。');
    expect(CONNECT_TOAST_MS).toBe(4000);
    expect(connectToastText('DeepSeek')).toBe('✓ 已连接 DeepSeek');
    expect(connectToastText('DeepSeek', 't-sim')).toBe(
      '✓ 已连接 DeepSeek，正在用真实模型重新回答你刚才的消息',
    );
    const rawError = 'upstream said: invalid api key sk-SECRET-9999';
    const authWith401 = formatVerifyError('DeepSeek', 'platform.deepseek.com', {
      error: rawError,
      kind: 'auth',
      status: 401,
    });
    expect(authWith401).toBe(
      'DeepSeek 拒绝了这个 Key（401）。检查是否复制完整，或到 platform.deepseek.com → API Keys 重新生成。Key 没有保存。',
    );
    const authWith403 = formatVerifyError('DeepSeek', 'platform.deepseek.com', {
      error: rawError,
      kind: 'auth',
      status: 403,
    });
    expect(authWith403).toBe(
      'DeepSeek 拒绝了这个 Key（403）。检查是否复制完整，或到 platform.deepseek.com → API Keys 重新生成。Key 没有保存。',
    );
    const authWithoutStatus = formatVerifyError('DeepSeek', 'platform.deepseek.com', {
      error: rawError,
      kind: 'auth',
    });
    expect(authWithoutStatus).toBe(
      'DeepSeek 拒绝了这个 Key。检查是否复制完整，或到 platform.deepseek.com → API Keys 重新生成。Key 没有保存。',
    );
    expect(authWithoutStatus).not.toContain('400');
    expect(authWithoutStatus).not.toContain('（');
    const networkMsg = formatVerifyError('DeepSeek', 'platform.deepseek.com', {
      error: rawError,
      kind: 'network',
    });
    expect(networkMsg).toBe('连不上 DeepSeek，检查网络后重试。Key 没有保存。');
    const quotaMsg = formatVerifyError('DeepSeek', 'platform.deepseek.com', {
      error: rawError,
      kind: 'quota',
      status: 402,
    });
    expect(quotaMsg).toBe('Key 可用，但账户余额不足。充值后再试。');
    const otherMsg = formatVerifyError('DeepSeek', 'platform.deepseek.com', {
      error: rawError,
      kind: 'other',
      status: 500,
    });
    expect(otherMsg).toBe('DeepSeek 没有通过测试，稍后再试。Key 没有保存。');
    const unknownMsg = formatVerifyError('DeepSeek', 'platform.deepseek.com', {
      error: rawError,
      kind: 'unexpected',
    });
    expect(unknownMsg).toBe('DeepSeek 没有通过测试，稍后再试。Key 没有保存。');
    expect(formatVerifyError('DeepSeek', 'platform.deepseek.com', null)).toBe(
      'DeepSeek 没有通过测试，稍后再试。Key 没有保存。',
    );
    for (const msg of [authWith401, authWith403, authWithoutStatus, networkMsg, quotaMsg, otherMsg, unknownMsg]) {
      expect(msg).not.toContain('upstream said');
      expect(msg).not.toContain('sk-SECRET');
    }
    expect(maskApiKeyPreview('sk-3f9a12345678c21e')).toBe('sk-3••••c21e');
    expect(maskApiKeyPreview('short')).toBe('');
  });
});

// 目标 (R7-01, direction A; Owner 2026-10-27): one rail item opens the titled 目标 panel. It groups goals only by
// state; what waits for the user's decision is in 待处理, so the panel has no group of its own for it.
describe('目标 (R7-01, direction A)', () => {
  const goal = (goalId: string, status: GoalStatus): Goal => ({
    goalId, botId: 'main', title: `目标 ${goalId}`, doneWhen: '你说停', deliverable: '每周一页纸', nextStep: '第 1 期',
    status, revision: 1, sourceTaskId: 't', createdAt: '2026-10-27T00:00:00Z', updatedAt: '2026-10-27T00:00:00Z',
  });

  it('is one rail item named 目标, pressed while its panel is open', () => {
    const items = buttons(rail()).filter(button => button.includes('rail-goals'));
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('aria-label="目标"');
    expect(items[0]).toContain('aria-pressed="false"');
    expect(buttons(rail({ goalsOpen: true })).find(b => b.includes('rail-goals'))).toContain('aria-pressed="true"');
    const panel = renderToStaticMarkup(createElement(SidePanel, { section: 'goals', onClose: noop, children: createElement('p') }));
    expect(panel).toContain('<h2 class="panel-title">目标</h2>');
  });

  it('groups goals only as 进行中, 已暂停 and 已完成或结束, each row opening its goal, with nothing to create there', () => {
    const html = renderToStaticMarkup(createElement(GoalsPanel, {
      goals: [goal('a', 'active'), goal('p', 'paused'), goal('d', 'done'), goal('e', 'ended')], bots: [bot], busy: false,
      onAct: async () => {}, onOpenChat: noop, loadPlans: async () => [], onLink: async () => {},
      loadProgress: async goalId => ({ goalId, runs: [] }), onOpenRun: noop,
    }));
    expect([...html.matchAll(/<h3>([^<]+)<\/h3>/gu)].map(match => match[1])).toEqual(['进行中', '已暂停', '已完成或结束']);
    expect(html).not.toContain('等你决定');
    expect(buttons(html).map(text)).toEqual(['a', 'p', 'd', 'e'].map(id => expect.stringContaining(`目标 ${id}`)));
    expect(html).not.toContain('<nav');
  });

  // 下一步 is written once, on the card, and never updated: it is the first step, and says nothing once a goal is over.
  it('names the step written at creation 第一步, and shows a settled goal\'s state instead', () => {
    const html = renderToStaticMarkup(createElement(GoalsPanel, {
      goals: [goal('a', 'active'), goal('d', 'done'), goal('e', 'ended')], bots: [bot], busy: false,
      onAct: async () => {}, onOpenChat: noop, loadPlans: async () => [], onLink: async () => {},
      loadProgress: async goalId => ({ goalId, runs: [] }), onOpenRun: noop,
    }));
    const rows = buttons(html).map(text);
    expect(rows[0]).toContain('第一步：第 1 期');
    expect(rows[1]).toContain('已完成');
    expect(rows[2]).toContain('已结束');
    expect(rows.slice(1).some(row => row.includes('第 1 期'))).toBe(false);
    expect(html).not.toContain('下一步');
  });
});
