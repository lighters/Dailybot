import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain';
import type { Deliverable } from '../src/contracts/deliverable';
import { api, ApiError, readFreeModelOffer, readFreeUsage, redeemFreeModel, type FreeModelStatus } from '../web/src/api';
import { decodeLibraryFile, readLibraryFile, validateLibraryFile } from '../web/src/library-import';
import { LibraryNoteCard } from '../web/src/LibraryPanel';
import { TaskArtifacts, TaskArtifactLink, TaskLibrarySnapshot } from '../web/src/TaskArtifacts';
import { DelegationCard, DelegationPicker, delegationMessage, delegationProgress, eligibleDelegationBots } from '../web/src/Delegation';
import type { ProductEvent, TaskStep } from '../src/contracts/events';
import { eventsTouch } from '../web/src/events';
import { TaskSteps } from '../web/src/TaskSteps';
import { ModelUsageBadge } from '../web/src/ModelUsage';
import { ConnectionRow, ConnectionsOverview, FreeModelCard, FreeUsageRow, UsageSettings } from '../web/src/ModelPanel';
import { SettingsContext } from '../web/src/settings-context';
import { SimulationStrip, type ModelStatus } from '../web/src/ModelStatusNote';
import { AccountMenu } from '../web/src/AccountMenu';
import { ComposerMenu } from '../web/src/ComposerMenu';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';
import { FREE_PAUSED_MESSAGE, FREE_QUOTA_MESSAGE } from '../src/runtime/budget';

const main: BotDefinition = { botId: 'main', ownerId: 'owner', name: '主助手', purpose: '工作伙伴', profileVersion: 1, status: 'active', pinned: false, hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-15T00:00:00Z', updatedAt: '2026-10-15T00:00:00Z' };
const specialist = { ...main, botId: 'specialist', name: '资料助手', isMain: false };
function task(patch: Partial<TaskRecord> = {}): TaskRecord { return { taskId: 'parent', runId: 'run', botId: main.botId, revision: 1, prompt: '总结材料', botSnapshot: main, history: [], status: 'running', phase: '执行中', maxRequests: 12, delayMs: 0, createdAt: main.createdAt, updatedAt: main.updatedAt, ...patch }; }
function bytes(value: string): ArrayBuffer { return new TextEncoder().encode(value).buffer as ArrayBuffer; }
afterEach(() => vi.unstubAllGlobals());

describe('Library file selection boundaries', () => {
  it('reads UTF-8 locally and preserves text, line endings, and filename', async () => {
    const content = ' 材料标题\r\n列一,列二\n\t中文 😀\n';
    await expect(readLibraryFile(new File([content], '材料.CSV'))).resolves.toEqual({ fileName: '材料.CSV', content });
    expect(decodeLibraryFile('note.md', bytes('\ufeff# 输入\r\n'))).toEqual({ fileName: 'note.md', content: '\ufeff# 输入\r\n' });
  });
  it('rejects unsupported files and oversize files before reading bytes', async () => {
    const arrayBuffer = vi.fn();
    await expect(readLibraryFile({ name: 'report.exe', size: 1, arrayBuffer } as unknown as File)).rejects.toThrow('.txt');
    await expect(readLibraryFile({ name: 'report.txt', size: 65537, arrayBuffer } as unknown as File)).rejects.toThrow('64 KiB');
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(() => validateLibraryFile('report.txt', 65536)).not.toThrow();
  });
  it('checks actual byte size, character limit, malformed UTF-8, and binary content', () => {
    expect(() => decodeLibraryFile('report.txt', new Uint8Array(65537).buffer)).toThrow('64 KiB');
    expect(() => decodeLibraryFile('report.md', bytes('中'.repeat(12000)))).not.toThrow();
    expect(() => decodeLibraryFile('report.md', bytes('中'.repeat(12001)))).toThrow('12,000');
    expect(() => decodeLibraryFile('report.txt', new Uint8Array([0xc3, 0x28]).buffer)).toThrow('UTF-8');
    for (const content of ['a\u0000b', 'a\u0085b', 'a\u007fb']) expect(() => decodeLibraryFile('report.txt', bytes(content))).toThrow('控制字符');
    expect(() => decodeLibraryFile('empty.txt', bytes(' \n\t'))).toThrow('没有');
  });
  it('preserves HTTP conflict status so edits can retain drafts and request merge', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: '资料版本冲突' }), { status: 409 })));
    const error = await api('/api/bots/main/library/note', { expectedRevision: 2, patch: { title: '改稿', content: '修改' } }, 'PATCH').catch(value => value);
    expect(error).toBeInstanceOf(ApiError); expect((error as ApiError).status).toBe(409);
  });
});

describe('document files for the Library', () => {
  it('hands PDF and Word files over as base64 for the server to parse', async () => {
    const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], '资料.PDF');
    await expect(readLibraryFile(pdf)).resolves.toEqual({ fileName: '资料.PDF', kind: 'pdf', bytes: 'JVBERg==' });
    const docx = new File([new Uint8Array([0x50, 0x4b])], 'weekly.docx');
    await expect(readLibraryFile(docx)).resolves.toEqual({ fileName: 'weekly.docx', kind: 'docx', bytes: 'UEs=' });
    const arrayBuffer = vi.fn();
    await expect(readLibraryFile({ name: 'big.pdf', size: 8 * 1024 * 1024 + 1, arrayBuffer } as unknown as File)).rejects.toThrow('8 MiB');
    expect(arrayBuffer).not.toHaveBeenCalled();
  });
  it('shows what was extracted from a document and offers the original file', () => {
    const note = {
      id: 'doc', title: '周报.pdf', content: '预览', fileName: '周报.pdf', revision: 1, createdAt: main.createdAt,
      document: { kind: 'pdf' as const, pages: 2, characters: 1234, truncated: false, bytes: 2048 },
    };
    const card = { botId: 'b', active: true, busy: false, onEdit() {}, onDelete() {} };
    const html = renderToStaticMarkup(createElement(LibraryNoteCard, { ...card, note }));
    expect(html).toContain('PDF · 2 页 · 1,234 字');
    expect(html).toContain('下载原文件');
    expect(html).not.toContain('下载原文<');
    const cut = renderToStaticMarkup(createElement(LibraryNoteCard, { ...card, note: {
      ...note, title: '长文.docx', fileName: '长文.docx', document: { kind: 'docx' as const, characters: 69300, truncated: true, bytes: 4096 },
    } }));
    expect(cut).toContain('Word · 69,300 字 · 只保留前 60,000 字');
  });
});

describe('Library and stored task inputs', () => {
  it('shows persisted versions and source download with encoded scoped IDs', () => {
    const html = renderToStaticMarkup(createElement(LibraryNoteCard, { botId: 'bot/a', active: true, busy: false, onEdit() {}, onDelete() {}, note: { id: 'note/a', title: '简报', content: '材料', fileName: 'source.md', revision: 3, createdAt: main.createdAt } }));
    expect(html).toContain('v3'); expect(html).toContain('source.md'); expect(html).toContain('/api/bots/bot%2Fa/library/note%2Fa/download');
    expect(html).toContain('aria-label="编辑 简报"');
    const legacy = renderToStaticMarkup(createElement(LibraryNoteCard, { botId: 'main', active: false, busy: false, onEdit() {}, onDelete() {}, note: { id: 'legacy', title: '旧笔记', content: '材料', createdAt: main.createdAt } }));
    expect(legacy).toContain('v1'); expect(legacy).toContain('disabled=""');
  });
  it('downloads only saved successful responses and never derives a snapshot from current Library', () => {
    for (const status of ['queued', 'running', 'failed', 'cancelled'] as const) expect(renderToStaticMarkup(createElement(TaskArtifactLink, { task: task({ status, response: '部分结果' }) }))).toBe('');
    expect(renderToStaticMarkup(createElement(TaskArtifactLink, { task: task({ status: 'succeeded', response: '   ' }) }))).toBe('');
    const html = renderToStaticMarkup(createElement(TaskArtifacts, { task: task({ taskId: 'task/a', status: 'succeeded', response: '结论', libraryContext: [{ id: 'source', title: '提交时标题', content: '提交时材料', revision: 2, fileName: 'source.csv', truncated: true }] }) }));
    expect(html).toContain('/api/tasks/task%2Fa/artifact'); expect(html).toContain('提交时标题'); expect(html).toContain('提交时材料'); expect(html).toContain('v2'); expect(html).toContain('已截断'); expect(html).toContain('source.csv');
    const legacy = renderToStaticMarkup(createElement(TaskLibrarySnapshot, { task: task({ libraryContext: [{ id: 'old', title: '旧输入', content: '保留材料' }] }) }));
    expect(legacy).toContain('v1'); expect(legacy).toContain('保存的片段');
  });
});

describe('main assistant delegation presentation', () => {
  it('offers only active specialist Bots in the same owner workspace and only from main', () => {
    const bots = [main, specialist, { ...specialist, botId: 'archived', status: 'archived' as const }, { ...specialist, botId: 'foreign', ownerId: 'other' }, { ...specialist, botId: 'hidden', hidden: true }];
    expect(eligibleDelegationBots(main, bots).map(bot => bot.botId)).toEqual(['specialist', 'hidden']);
    expect(eligibleDelegationBots(specialist, bots)).toEqual([]);
    expect(delegationMessage('资料助手', '  总结这次材料  ')).toBe('让「资料助手」负责：总结这次材料');
  });
  it('shows persisted child progress and opens independent chat without exposing internal task state', () => {
    const receipt = { childTaskId: 'child', botId: specialist.botId, botName: specialist.name };
    const parent = task({
      delegations: [receipt],
      delegationContext: [{ botId: 'secret-bot-id', name: '内部候选', purpose: 'PRIVATE_PURPOSE', profileVersion: 8 }],
    });
    const child = task({ taskId: 'child', botId: specialist.botId, parentTaskId: 'parent', origin: 'delegation', phase: 'INTERNAL_STATE_JSON', history: [{ role: 'system', content: 'PRIVATE_HISTORY' }] });
    const html = renderToStaticMarkup(createElement(DelegationCard, { task: parent, receipt, child, onOpenBot() {} }));
    expect(html).toContain('正在处理');
    // The live region names whose state it is: several cards can sit under one message.
    expect(html).toMatch(/role="status"><span class="visually-hidden">资料助手<\/span>/u);
    expect(html).toMatch(/已交给.*资料助手/u);
    expect(html).toContain('aria-label="打开「资料助手」的独立聊天"');
    for (const secret of ['INTERNAL_STATE_JSON', 'PRIVATE_HISTORY', 'PRIVATE_PURPOSE', 'secret-bot-id']) expect(html).not.toContain(secret);
    expect(delegationProgress(parent, task({ status: 'queued' }))).toBe('等待开始');
    expect(delegationProgress(parent, task({ status: 'running', phase: '等待恢复执行' }))).toBe('等待恢复');
    expect(delegationProgress(parent, task({ status: 'failed', error: 'model_error: secret' }))).toContain('没有完成');
    expect(delegationProgress(parent, task({ status: 'cancelled' }))).toContain('已取消');
    // With several cards under one message, only the last one says the main assistant is summarising.
    const running = task({ status: 'running' });
    expect(delegationProgress(running, task({ status: 'succeeded' }), false)).toBe('已完成');
    expect(delegationProgress(running, task({ status: 'succeeded' }), true)).toBe('已完成 · 主助手正在汇总');
    expect(delegationProgress(task({ status: 'succeeded' }), task({ status: 'succeeded' }), true)).toBe('已完成');
  });
  it('keeps saved specialist results visible if parent summary fails and renders picker from draft', () => {
    const receipt = { childTaskId: 'child', botId: specialist.botId, botName: specialist.name };
    const parent = task({ status: 'failed', delegations: [receipt] });
    const child = task({ taskId: 'child', status: 'succeeded', response: '# 已整理\n材料摘要' });
    const html = renderToStaticMarkup(createElement(DelegationCard, { task: parent, receipt, child, onOpenBot() {} }));
    expect(html).toContain('成果已保存'); expect(html).toContain('材料摘要');
    // Several cards sit under one message, so each disclosure names its assistant.
    expect(html).toContain(`查看「${specialist.name}」的成果`);
    expect(html).toContain('/api/tasks/child/artifact'); expect(html).not.toContain('主助手已汇总');
    const picker = renderToStaticMarkup(createElement(DelegationPicker, { bots: [specialist], draft: '整理材料目标', busy: false, async onSend() { return true; }, onClose() {} }));
    expect(picker).toContain('整理材料目标'); expect(picker).toContain('资料助手');
    expect(picker).toContain('aria-label="交给助手"');
    // Named as the + menu item that opens it, and the keyboard lands in it.
    expect(picker).toContain('<strong>交给助手</strong>');
    expect(picker).not.toContain('交给 Bot');
    // With no specialist yet there is no field: the keyboard lands on the close button instead of the page.
    const empty = renderToStaticMarkup(createElement(DelegationPicker, {
      bots: [], draft: '', busy: false, async onSend() { return true; }, onClose() {},
    }));
    expect(empty).toMatch(/<button[^>]*aria-label="关闭协作选择"[^>]*autofocus=""|<button[^>]*autofocus=""[^>]*aria-label="关闭协作选择"/u);
    expect(picker).toContain('autofocus=""');
    expect(picker).toContain('只分享本轮资料快照，不发送整段聊天');
  });
  it('explains name ambiguity while keeping the natural language handoff contract', () => {
    const duplicate = { ...specialist, botId: 'second-specialist', name: ` ${specialist.name} ` };
    const picker = renderToStaticMarkup(createElement(DelegationPicker, { bots: [specialist, duplicate], draft: '总结资料', busy: false, async onSend() { return true; }, onClose() {} }));
    expect(picker).toContain('存在同名 Bot'); expect(picker).toContain('改成唯一名称');
    expect(delegationMessage(specialist.name, '总结资料')).toBe('让「资料助手」负责：总结资料');
  });
});

describe('Product events and task step timeline', () => {
  it('eventsTouch filters by bot, task and type', () => {
    const ev1: ProductEvent = {
      seq: 1,
      type: 'task.updated',
      botId: 'bot-1',
      taskId: 'task-1',
      data: {},
      createdAt: '2026-10-15T00:00:00Z',
    };
    const ev2: ProductEvent = {
      seq: 2,
      type: 'message.created',
      botId: 'bot-2',
      taskId: 'task-2',
      data: {},
      createdAt: '2026-10-15T00:00:00Z',
    };
    const ev3: ProductEvent = {
      seq: 3,
      type: 'settings.updated',
      data: {},
      createdAt: '2026-10-15T00:00:00Z',
    };

    expect(eventsTouch([ev1], { botId: 'bot-1' })).toBe(true);
    expect(eventsTouch([ev1], { botId: 'bot-2' })).toBe(false);
    expect(eventsTouch([ev1], { taskId: 'task-1' })).toBe(true);
    expect(eventsTouch([ev1], { taskId: 'task-2' })).toBe(false);
    expect(eventsTouch([ev1], { types: ['task.updated'] })).toBe(true);
    expect(eventsTouch([ev1], { types: ['message.created'] })).toBe(false);

    expect(eventsTouch([ev1, ev2], { botId: 'bot-2' })).toBe(true);
    expect(eventsTouch([ev3], { types: ['settings.updated'] })).toBe(true);
    expect(eventsTouch([], { botId: 'bot-1' })).toBe(false);
  });

  it('TaskSteps renders labels and statuses in order', () => {
    const steps: TaskStep[] = [
      {
        taskId: 't1',
        toolCallId: 'c1',
        toolName: 'library_search',
        label: '检索资料',
        status: 'running',
        startedAt: '2026-10-15T09:00:00Z',
      },
      {
        taskId: 't1',
        toolCallId: 'c2',
        toolName: 'web_fetch',
        label: '读取网页',
        status: 'succeeded',
        startedAt: '2026-10-15T09:00:01Z',
        finishedAt: '2026-10-15T09:00:02Z',
      },
      {
        taskId: 't1',
        toolCallId: 'c3',
        toolName: 'manage_routine',
        label: '管理计划',
        status: 'failed',
        startedAt: '2026-10-15T09:00:03Z',
        finishedAt: '2026-10-15T09:00:04Z',
      },
    ];

    const html = renderToStaticMarkup(createElement(TaskSteps, { steps }));
    expect(html).toContain('检索资料');
    expect(html).toContain('读取网页');
    expect(html).toContain('管理计划');
    expect(html).toContain('失败');

    const list = html.slice(html.indexOf('</summary>'));
    const idx1 = list.indexOf('检索资料');
    const idx2 = list.indexOf('读取网页');
    const idx3 = list.indexOf('管理计划');
    expect(idx1).toBeLessThan(idx2);
    expect(idx2).toBeLessThan(idx3);
  });

  it('TaskSteps renders nothing for an empty list', () => {
    expect(renderToStaticMarkup(createElement(TaskSteps, { steps: [] }))).toBe('');
  });
});

describe('model routing badges and connection rows', () => {
  const usage = { providerId: 'openai', modelId: 'gpt-6.1-sol', tier: 'strong' as const, crossTier: false, fallbacks: [] };
  it('renders the model and tier, adding cross-tier and fallback notes', () => {
    expect(renderToStaticMarkup(createElement(ModelUsageBadge, { usage }))).toContain('gpt-6.1-sol · 强力');
    expect(renderToStaticMarkup(createElement(ModelUsageBadge, { usage: { ...usage, crossTier: true } }))).toContain('强力 · 跨档');
    const fallbacks = [{ providerId: 'openai', modelId: 'gpt-6.1-sol', reason: 'rate_limit' as const }];
    expect(renderToStaticMarkup(createElement(ModelUsageBadge, { usage: { ...usage, fallbacks } }))).toContain('已降级 1 次（限流）');
  });
  it('renders nothing for tasks without model usage', () => {
    expect(renderToStaticMarkup(createElement(ModelUsageBadge, {}))).toBe('');
  });
  const base = {
    providerId: 'openai',
    name: 'OpenAI',
    authTypes: [
      { type: 'oauth' as const, name: 'ChatGPT', subscription: true },
      { type: 'api_key' as const, name: 'API key', subscription: false },
    ],
  };
  const row = (status: 'connected' | 'needs_reauth' | 'disconnected') =>
    renderToStaticMarkup(
      createElement(ConnectionRow, {
        connection: { ...base, status },
        busy: false,
        login: { status: 'idle' },
        onLogin: () => {},
        onApiKey: async () => true,
        onDisconnect: () => {},
        onCallback: async () => true,
        onCancel: () => {},
      })
    );
  it('shows the action that fits each connection status', () => {
    expect(row('connected')).toContain('断开');
    expect(row('needs_reauth')).toContain('重新连接');
    const disconnected = row('disconnected');
    expect(disconnected).toContain('用订阅登录');
    expect(disconnected).toContain('填写 API key');
    expect(disconnected).toContain('type="password"');
    expect(disconnected).toContain('autoComplete="off"');
  });
  it('uses the shared settings field, submit button semantics and button for API keys instead of native inline controls', () => {
    const html = row('disconnected');
    expect(html).toContain('class="api-key-form connector-form"');
    expect(html).toMatch(/class="settings-button\b[^"]*"/u);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>连接并验证<\/button>/u);
    expect(html).toContain('placeholder="粘贴 API Key"');
    expect(html).toContain('aria-describedby=');
  });
  const state = {
    connections: [],
    routing: {},
    liveLimit: 100,
    liveUsed: 3,
    budget: { dailyLiveRequests: 100, perTaskRequests: 12 },
    login: { status: 'idle' },
    free: { available: false, status: 'disconnected' as const },
  };
  const overview = (patch: object) => renderToStaticMarkup(createElement(ConnectionsOverview, { state: { ...state, ...patch } }));
  it('shows a loading state with no placeholder numbers before data arrives', () => {
    const hooks = {
      theme: 'system' as const,
      onTheme: () => true,
      appearance: { light: 'dailybot', dark: 'dailybot', custom: [] },
      onAppearance: () => true,
      onPreview() {},
      showAll: false,
      onToggleShowAll() {},
      onModelsChanged() {},
    };
    const html = renderToStaticMarkup(createElement(SettingsContext.Provider, { value: hooks }, createElement(UsageSettings)));
    expect(html).toContain('正在读取模型连接…');
    expect(html).not.toContain('今日真实请求');
    expect(html).not.toContain('未连接');
  });
  it('shows the empty state only when nothing is connected and no tier is routed', () => {
    expect(overview({})).toContain('还没有连接模型服务，连接后即可开始真实任务。');
    const routing = { strong: { providerId: 'openai', modelId: 'gpt-6.1-sol' } };
    expect(overview({ routing })).not.toContain('还没有连接模型服务，连接后即可开始真实任务。');
    expect(overview({ connections: [{ ...base, status: 'connected' }] })).not.toContain('还没有连接模型服务，连接后即可开始真实任务。');
  });
  it('shows a catalog error as an alert', () => {
    const html = overview({ catalogError: '模型授权存储无法读取，请检查后重试' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('模型授权存储无法读取，请检查后重试');
    expect(overview({})).not.toContain('role="alert"');
  });
  it('renders the routing badge for a completed reply task', () => {
    const done = task({ status: 'succeeded', modelUsage: usage });
    expect(renderToStaticMarkup(createElement(ModelUsageBadge, { usage: done.modelUsage }))).toContain('gpt-6.1-sol · 强力');
  });
  it('puts the model badge after a published Page and its short reply, outside the document card', () => {
    const minutes = '# 周会纪要\n\n## 决策\n- 周一上线帮助页\n\n## 待办\n- 小李：截图（日期待核）';
    const done = task({ taskId: 'done', status: 'succeeded', modelUsage: usage, response: '纪要已保存。' });
    const page: Deliverable = {
      id: 'dlv:done', rootId: 'dlv:done', botId: main.botId, taskId: done.taskId, title: '周会纪要', version: 1,
      createdAt: main.createdAt, page: { content: minutes, simulated: false },
    };
    const reply = {
      id: 'r', taskId: done.taskId, botId: main.botId, role: 'assistant' as const,
      content: done.response!, createdAt: main.createdAt,
    };
    const props = chatProps([reply], [done]);
    const html = renderToStaticMarkup(createElement(ChatMessages, {
      ...props, chat: { ...props.chat, pages: [page] }, onOpenPage() {}, onReply() {},
    }));
    expect(html).toContain('class="page-card"');
    expect(html).toContain('with-result');
    const cardStart = html.indexOf('class="page-card"');
    const cardEnd = html.indexOf('</article>', cardStart);
    const card = html.slice(cardStart, cardEnd);
    expect(cardStart).toBeGreaterThan(html.indexOf('message-body'));
    expect(html.indexOf('纪要已保存。')).toBeLessThan(cardStart);
    expect(html.indexOf('message-actions')).toBeGreaterThan(cardEnd);
    expect(html.indexOf('model-usage-badge')).toBeGreaterThan(html.indexOf('message-actions'));
    expect(card).toContain('markdown-heading level-1');
    expect(card).not.toContain('model-usage-badge');
    expect(card).not.toContain('role="toolbar"');
    expect(html).not.toMatch(/deliverable-card|deliverable-bar|保存为成果|继续修改/u);
  });
});


describe('explicit simulation strip vs silent production composer chrome', () => {
  it('keeps an explicit simulation strip only in simulation mode and renders nothing in production modes', () => {
    const strip = (mode: string) => renderToStaticMarkup(createElement(SimulationStrip, { mode, onConnect: () => {} }));
    const html = strip('simulation');
    expect(html).toContain('开发模拟模式 · 当前为本地测试回复，非真实模型');
    expect(html).toContain('>连接模型服务</button>');
    expect(html).not.toContain('隐藏');
    expect(strip('live')).toBe('');
    expect(strip('unconfigured')).toBe('');
    expect(strip('unavailable')).toBe('');
    // Before /api/status answers the mode is unknown; a connected user must not see a flash of the prompt.
    expect(strip('')).toBe('');
  });

  it('leaves the connect button to the welcome card while that card shows one', () => {
    const html = renderToStaticMarkup(createElement(SimulationStrip, { mode: 'simulation', cardOffersConnect: true, onConnect: () => {} }));
    expect(html).toContain('开发模拟模式 · 当前为本地测试回复，非真实模型');
    expect(html).not.toContain('<button');
  });
});

describe('account menu', () => {
  const menu = (status: ModelStatus, open = false) => renderToStaticMarkup(createElement(AccountMenu, {
    status, open, theme: 'light', onTheme() {}, onToggle() {}, onClose() {}, onOpenSettings() {},
  }));
  it('flags simulation, unconfigured, unavailable and model failures on the account button only', () => {
    const simulation = menu({ text: '开发模拟模式 · 回复不是真实模型', tone: 'simulation' });
    expect(simulation).toContain('class="account-dot simulation"');
    expect(simulation).toContain('aria-label="账户与设置，当前为开发模拟模式"');
    const unconfigured = menu({ text: '未连接模型服务', tone: 'unconfigured' });
    expect(unconfigured).toContain('class="account-dot unconfigured"');
    expect(unconfigured).toContain('aria-label="账户与设置，未连接模型服务"');
    const unavailable = menu({ text: '模型服务暂不可用', tone: 'unavailable' });
    expect(unavailable).toContain('class="account-dot unavailable"');
    expect(unavailable).toContain('aria-label="账户与设置，模型服务暂不可用"');
    expect(menu({ text: '最近一次回复失败 · 14:32', tone: 'failed' })).toContain('class="account-dot failed"');
    for (const tone of ['ok', 'idle', 'unknown'] as const) expect(menu({ text: '', tone })).not.toContain('account-dot');
  });
  it('offers only settings and appearance when open', () => {
    const html = menu({ text: '已连接 · 最近回复正常 14:30', tone: 'ok' }, true);
    expect(html).toContain('role="menu"');
    for (const label of ['设置…', '切换深色']) expect(html).toContain(label);
    // Detailed appearance and pairing stay in their settings sections.
    expect(html).not.toContain('外观');
    expect(menu({ text: '', tone: 'ok' })).not.toContain('role="menu"');
  });
});

describe('composer plus menu', () => {
  const menu = (isMain: boolean) => renderToStaticMarkup(createElement(ComposerMenu, {
    isMain, open: true, disabled: false, onToggle() {}, onClose() {}, onAddFile() {}, onStarters() {}, onDelegate() {},
  }));
  it('offers files and starters everywhere, and delegation only on the main assistant', () => {
    expect(menu(true)).toContain('aria-label="添加资料、常用任务或交给助手"');
    for (const label of ['添加资料', '常用任务', '交给助手']) expect(menu(true)).toContain(`<strong>${label}</strong>`);
    for (const hint of ['PDF、Word 或文本', '按这个助手的职责起步', '让专业助手负责一部分']) expect(menu(true)).toContain(hint);
    expect(menu(false)).toContain('常用任务');
    expect(menu(false)).not.toContain('<strong>交给助手</strong>');
  });
});

describe('built-in free model', () => {
  const PRIVACY = '免费模型的请求会经过 Dailybot 服务器转发给 MiniMax。服务器只记录次数和 token 用量，不保存对话内容。'
    + '连接自己的模型后，请求将直接发往你选择的服务。';
  const card = (free: FreeModelStatus, error = '') => renderToStaticMarkup(createElement(FreeModelCard, {
    free, busy: false, error, onRedeem: async () => {}, onDisconnect() {},
  }));
  it('free model card shows the privacy notice before redeeming', () => {
    const html = card({ available: true, status: 'disconnected' });
    expect(html).toContain('使用 Dailybot 免费模型');
    expect(html).toContain(PRIVACY);
    expect(html).toMatch(/<label[^>]*>邀请码<input/u);
    expect(html).toContain('autoComplete="off"');
    expect(html.indexOf(PRIVACY)).toBeLessThan(html.indexOf('<input'));
    expect(html).toContain('>兑换</button>');
    expect(html).not.toContain('断开');
    expect(html).not.toContain('role="alert"');
  });
  it('redeem success switches the card to connected', async () => {
    const connected = { free: { available: true, status: 'connected' as const } };
    const fetch = vi.fn(async () => new Response(JSON.stringify(connected), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const state = await redeemFreeModel('INVITE-1');
    expect(fetch).toHaveBeenCalledWith('/api/models/free/redeem', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ code: 'INVITE-1' }),
    }));
    const html = card(state.free);
    expect(html).toContain('已连接');
    expect(html).toContain('>断开</button>');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('兑换');
  });
  it('a refused invite is shown as an alert and the code can be entered again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: '邀请码无效或已使用' }), { status: 400 })));
    const error = await redeemFreeModel('USED').catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ApiError);
    const html = card({ available: true, status: 'disconnected' }, (error as ApiError).message);
    expect(html).toMatch(/role="alert"[^>]*>邀请码无效或已使用/u);
    expect(html).toContain('<input');
  });
  it('a revoked device asks for a new invite code and can still disconnect', () => {
    const html = card({ available: true, status: 'needs_reauth' });
    expect(html).toContain('需要重新输入邀请码');
    expect(html).toContain('<input');
    expect(html).toContain('>断开</button>');
  });
  it('unavailable gateway shows 暂未开放 and no redeem button', () => {
    const html = card({ available: false, status: 'disconnected' });
    expect(html).toContain('免费模型暂未开放');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<input');
  });
  it('usage row shows used and limit', () => {
    const html = renderToStaticMarkup(createElement(FreeUsageRow, {
      usage: { available: true, used: 3, limit: 100, service: 'ok' },
    }));
    expect(html).toContain('免费模型今日已用 3 / 100 次');
    expect(html).toContain('服务正常');
    expect(html).not.toMatch(/[¥元]/u);
    const paused = renderToStaticMarkup(createElement(FreeUsageRow, {
      usage: { available: true, used: 3, limit: 100, service: 'paused' },
    }));
    expect(paused).toContain('服务暂停');
  });
  it('usage row shows unavailable message instead of stale numbers', async () => {
    const html = renderToStaticMarkup(createElement(FreeUsageRow, {
      usage: { available: false, message: '暂时无法读取免费额度' },
    }));
    expect(html).toContain('暂时无法读取免费额度');
    expect(html).not.toMatch(/\d+ \/ \d+/u);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(readFreeUsage()).resolves.toEqual({ available: false, message: '暂时无法读取免费额度' });
  });
  it('connect prompts offer invite code in dev simulation strip and direct onboarding connect in unconfigured mode', () => {
    const strip = (offerFreeModel: boolean) => renderToStaticMarkup(createElement(SimulationStrip, {
      mode: 'simulation', offerFreeModel, onConnect() {},
    }));
    expect(strip(true)).toContain('>输入邀请码</button>');
    expect(strip(false)).toContain('>连接模型服务</button>');
    const welcome = renderToStaticMarkup(createElement(ChatMessages, {
      ...chatProps([], []), mode: 'unconfigured', onSkipOnboarding() {},
    }));
    expect(welcome).toContain('>连接模型服务</button>');
    expect(welcome).toContain('>稍后设置</button>');
  });
  it('connect prompts offer the invite code only while the free model is open and not connected', async () => {
    const answer = (free: FreeModelStatus) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ free }))));
    answer({ available: true, status: 'disconnected' });
    await expect(readFreeModelOffer()).resolves.toBe(true);
    answer({ available: true, status: 'needs_reauth' });
    await expect(readFreeModelOffer()).resolves.toBe(true);
    answer({ available: true, status: 'connected' });
    await expect(readFreeModelOffer()).resolves.toBe(false);
    answer({ available: false, status: 'disconnected' });
    await expect(readFreeModelOffer()).resolves.toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(readFreeModelOffer()).resolves.toBe(false);
  });
  it('a free quota failure shows the host message and keeps the model entry', () => {
    for (const reason of [FREE_QUOTA_MESSAGE, FREE_PAUSED_MESSAGE]) {
      const failed = task({ taskId: 'free', status: 'failed', error: reason, modelFailure: { kind: 'provider', stage: 'connect' } });
      const asked = { id: 'm', botId: main.botId, role: 'user' as const, content: '总结材料', createdAt: main.createdAt, taskId: 'free' };
      const html = renderToStaticMarkup(createElement(ChatMessages, chatProps([asked], [failed])));
      expect(html).toContain(reason);
      expect(html).not.toContain('请求预算已用完');
      expect(html).toContain('检查模型连接');
    }
  });
});

function chatProps(messages: ChatMessagesProps['chat']['messages'], tasks: TaskRecord[]): ChatMessagesProps {
  return {
    bot: main, bots: [main], chat: { bot: main, messages, tasks }, taskSteps: {}, deltas: {},
    onDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {},
    onOpenModels() {}, async onConfirmProposal() {}, async onDismissProposal() {}, onCancelTask() {},
  };
}
