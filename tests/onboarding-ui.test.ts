import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition, ChatMessage, TaskRecord } from '../src/contracts/domain';
import {
  ApiError,
  availabilityFromMode,
  isModelAdmissionError,
  MODEL_NOT_CONNECTED_CODE,
  MODEL_UNAVAILABLE_CODE,
} from '../web/src/api';
import { modelStatus, ModelStatusNote, SimulationStrip } from '../web/src/ModelStatusNote';
import { AccountMenu } from '../web/src/AccountMenu';
import { ChatMessages } from '../web/src/ChatMessages';
import { ConnectionsOverview, UsageSettings, type ModelState } from '../web/src/ModelPanel';
import { SettingsContext } from '../web/src/settings-context';
import { BotCreate } from '../web/src/BotCreate';
import {
  canSkipOnboardingView,
  CONNECT_MODEL_LABEL,
  isConnectReturnOwned,
  MODEL_CONNECTED_TOAST,
  RETURN_TO_SEND_NOTICE,
  SKIP_ONBOARDING_LABEL,
  WELCOME_BODY,
  WELCOME_HEADING,
} from '../web/src/onboarding';

const mainBot: BotDefinition = {
  botId: 'main',
  ownerId: 'o',
  name: 'Daily',
  purpose: '你的主助手',
  profileVersion: 1,
  status: 'active',
  pinned: false,
  hidden: false,
  isMain: true,
  color: '#168a83',
  createdAt: '2026-10-21T00:00:00Z',
  updatedAt: '2026-10-21T00:00:00Z',
};

const helperBot: BotDefinition = {
  ...mainBot,
  botId: 'helper-1',
  name: '调研助手',
  purpose: '帮你检索资料并归纳重点',
  isMain: false,
};

const noop = () => {};

function baseChatProps(messages: ChatMessage[] = [], tasks: TaskRecord[] = []) {
  return {
    bot: mainBot,
    chat: { bot: mainBot, messages, tasks },
    bots: [mainBot, helperBot],
    taskSteps: {},
    deltas: {},
    activeTaskId: undefined,
    scrollToken: 0,
    onSelectBot: noop,
    onOpenResult: noop,
    onOpenPage: noop,
    onOpenTasks: noop,
    onDraft: noop,
    onOpenBot: noop,
    onOpenRoutines: noop,
    onRetry: noop,
    onResend: noop,
    onOpenModels: noop,
    onSkipOnboarding: noop,
    onboardingSkipped: false,
    onConfirmProposal: async () => {},
    onDismissProposal: async () => {},
    onCancelTask: noop,
  };
}

describe('Real Work Onboarding contracts & status', () => {
  it('parses ApiError model admission refusal codes without confusing generic errors', () => {
    const notConnected = new ApiError('请先连接模型服务', 409, MODEL_NOT_CONNECTED_CODE);
    const unavailable = new ApiError('当前模型服务不可用', 409, MODEL_UNAVAILABLE_CODE);
    const generic = new ApiError('参数无效', 400);
    const network = new Error('network failed');

    expect(notConnected.code).toBe('MODEL_NOT_CONNECTED');
    expect(isModelAdmissionError(notConnected)).toBe(true);
    expect(isModelAdmissionError(unavailable)).toBe(true);
    expect(isModelAdmissionError(generic)).toBe(false);
    expect(isModelAdmissionError(network)).toBe(false);
  });

  it('derives model availability from status mode and explicit host availability', () => {
    expect(availabilityFromMode('')).toBeUndefined();
    expect(availabilityFromMode('unexpected-host-state')).toBeUndefined();
    expect(availabilityFromMode('unconfigured')).toEqual({ mode: 'unconfigured', canRun: false });
    expect(availabilityFromMode('unavailable')).toEqual({ mode: 'unavailable', canRun: false });
    expect(availabilityFromMode('live')).toEqual({ mode: 'live', canRun: true });
    expect(availabilityFromMode('simulation')).toEqual({ mode: 'simulation', canRun: true });
    expect(
      availabilityFromMode('live', { mode: 'unavailable', canRun: false, reason: '模型额度已耗尽' }),
    ).toEqual({ mode: 'unavailable', canRun: false, reason: '模型额度已耗尽' });
  });

  it('hides SimulationStrip in normal modes and shows truthful non-simulation status copy', () => {
    const now = new Date('2026-11-14T12:00:00Z');
    for (const mode of ['', 'unconfigured', 'unavailable', 'live']) {
      const strip = renderToStaticMarkup(createElement(SimulationStrip, { mode, onConnect: noop }));
      expect(strip).toBe('');
    }

    const devStrip = renderToStaticMarkup(createElement(SimulationStrip, { mode: 'simulation', onConnect: noop }));
    expect(devStrip).toContain('开发模拟模式');

    const unconfiguredStatus = modelStatus('unconfigured', now);
    expect(unconfiguredStatus.tone).toBe('unconfigured');
    expect(unconfiguredStatus.text).toContain('未连接模型服务');
    expect(unconfiguredStatus.text).not.toContain('模拟');

    const unavailableStatus = modelStatus('unavailable', now, undefined, {
      mode: 'unavailable',
      canRun: false,
      reason: '已保存的凭据无效',
    });
    expect(unavailableStatus.tone).toBe('unavailable');
    expect(unavailableStatus.text).toContain('暂不可用');
    expect(unavailableStatus.text).toContain('已保存的凭据无效');
    expect(unavailableStatus.text).not.toContain('未连接模型');

    const footerHtml = renderToStaticMarkup(createElement(ModelStatusNote, { status: unconfiguredStatus }));
    expect(footerHtml).toBe('');
    expect(renderToStaticMarkup(createElement(ModelStatusNote, { status: unavailableStatus }))).toBe('');
  });

  it('flags AccountMenu honestly for unconfigured, unavailable, and failed live states', () => {
    const now = new Date('2026-11-14T12:00:00Z');
    const unconfiguredBtn = renderToStaticMarkup(createElement(AccountMenu, {
      open: false,
      status: modelStatus('unconfigured', now),
      theme: 'light',
      onToggle: noop,
      onClose: noop,
      onOpenSettings: noop,
      onTheme: noop,
    }));
    expect(unconfiguredBtn).toContain('未连接模型服务');
    expect(unconfiguredBtn).not.toContain('模拟');

    const unavailableBtn = renderToStaticMarkup(createElement(AccountMenu, {
      open: false,
      status: modelStatus('unavailable', now),
      theme: 'light',
      onToggle: noop,
      onClose: noop,
      onOpenSettings: noop,
      onTheme: noop,
    }));
    expect(unavailableBtn).toContain('暂不可用');
  });
});

describe('Real Work Onboarding welcome, skip & legacy simulation markers', () => {
  it('offers editable local examples and three app shortcuts, with no example output injected into the chat', () => {
    const props = { ...baseChatProps(), mode: 'unconfigured', onOpenMarket() {} };
    const html = renderToStaticMarkup(createElement(ChatMessages, props));
    expect(html).toContain('用示例起草');
    expect(html).toContain('用我的材料');
    expect(html).toContain('示例原文');
    expect(html).toContain('整理示例');
    expect(html).not.toContain('class="message-bubble"');
    for (const app of ['wecom', 'feishu', 'gitee']) expect(html).toContain(`data-welcome-app="${app}"`);
    const drafted = renderToStaticMarkup(createElement(ChatMessages, { ...props, hasDraft: true }));
    expect(drafted).toContain('追加示例');
    expect(drafted).toContain('只追加要求');
    const skipped = renderToStaticMarkup(createElement(ChatMessages, { ...props, onboardingSkipped: true }));
    expect(skipped).not.toContain('用示例起草');
    expect(skipped).toContain('更多插件');
  });

  it('renders approved concise welcome for main unconfigured non-skipped empty chat with single connect entry', () => {
    const html = renderToStaticMarkup(
      createElement(ChatMessages, {
        ...baseChatProps(),
        mode: 'unconfigured',
        availability: { mode: 'unconfigured', canRun: false },
      }),
    );
    expect(html).toContain(WELCOME_HEADING);
    expect(html).toContain(WELCOME_BODY);
    expect(html).toContain(CONNECT_MODEL_LABEL);
    expect(html).toContain(SKIP_ONBOARDING_LABEL);
    expect(html).not.toContain('先用模拟模式看看');
    expect(html).not.toContain('今天，想推进哪件事？');
    expect(html.match(/连接模型服务/gu)?.length).toBe(1);
  });

  it('does not flash welcome before /api/status resolves and hides welcome once skipped', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(ChatMessages, {
        ...baseChatProps(),
        mode: '',
        availability: undefined,
      }),
    );
    expect(loadingHtml).not.toContain(WELCOME_HEADING);
    expect(loadingHtml).not.toContain(CONNECT_MODEL_LABEL);

    const skippedHtml = renderToStaticMarkup(
      createElement(ChatMessages, {
        ...baseChatProps(),
        mode: 'unconfigured',
        availability: { mode: 'unconfigured', canRun: false },
        onboardingSkipped: true,
      }),
    );
    expect(skippedHtml).not.toContain(WELCOME_HEADING);
    expect(skippedHtml).toContain('今天，想推进哪件事？');
    expect(skippedHtml).not.toContain('连接模型服务');
  });

  it('shows truthful unavailable hint instead of unconfigured welcome', () => {
    const unavailableHtml = renderToStaticMarkup(
      createElement(ChatMessages, {
        ...baseChatProps(),
        mode: 'unavailable',
        availability: { mode: 'unavailable', canRun: false, reason: '当前没有可用的路由模型' },
      }),
    );
    expect(unavailableHtml).not.toContain(WELCOME_HEADING);
    expect(unavailableHtml).toContain('当前没有可用的路由模型');
    expect(unavailableHtml).toContain('检查模型服务');

    const helperHtml = renderToStaticMarkup(
      createElement(ChatMessages, {
        ...baseChatProps(),
        bot: helperBot,
        chat: { bot: helperBot, messages: [], tasks: [] },
        mode: 'unconfigured',
        availability: { mode: 'unconfigured', canRun: false },
      }),
    );
    expect(helperHtml).toContain('我是 调研助手');
    expect(helperHtml).not.toContain(WELCOME_HEADING);
  });

  it.each(['fresh', 'pending'] as const)('opens bot creation with a %s browser draft and no model connection', draft => {
    const pending = { name: '待确认助手', purpose: '整理资料', requestId: 'req-1', submitted: true };
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === 'dailybot.creation' && draft === 'pending' ? JSON.stringify(pending) : null,
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });

    const createHtml = renderToStaticMarkup(
      createElement(BotCreate, {
        onClose: noop,
        onCreated: noop,
      }),
    );
    expect(createHtml).toContain('创建时不调用模型，也不需要连接账号');
    expect(createHtml).not.toContain(CONNECT_MODEL_LABEL);
    expect(createHtml.includes(pending.name)).toBe(draft === 'pending');
    expect(createHtml.includes('上次创建尚未确认')).toBe(draft === 'pending');
  });

  it('retains legacy simulated message marker on historical turns', () => {
    const simTask: TaskRecord = {
      taskId: 't-old-sim',
      runId: 'r-old-sim',
      botId: 'main',
      prompt: '整理昨天记录',
      status: 'succeeded',
      phase: '模拟回复已保存',
      revision: 1,
      history: [],
      maxRequests: 1,
      delayMs: 0,
      botSnapshot: mainBot,
      createdAt: '2026-10-28T00:00:00Z',
      updatedAt: '2026-10-28T00:00:01Z',
    };
    const msgs: ChatMessage[] = [
      {
        id: 'u1',
        botId: 'main',
        taskId: 't-old-sim',
        role: 'user',
        content: '整理昨天记录',
        createdAt: '2026-10-28T00:00:00Z',
      },
      {
        id: 'a1',
        botId: 'main',
        taskId: 't-old-sim',
        role: 'assistant',
        content: '（模拟回复）历史测试回复',
        createdAt: '2026-10-28T00:00:01Z',
      },
    ];
    const html = renderToStaticMarkup(
      createElement(ChatMessages, {
        ...baseChatProps(msgs, [simTask]),
        mode: 'unconfigured',
        availability: { mode: 'unconfigured', canRun: false },
      }),
    );
    expect(html).toContain('模拟回复');
  });

  it('tracks return ownership cleanly when user switches conversation or closes settings', () => {
    expect(
      isConnectReturnOwned(
        { sourceKey: 'bot:main', fromComposerSend: true, openedAtMode: 'unconfigured', visitSeq: 3 },
        { currentSourceKey: 'bot:main', visitSeq: 3, settingsSection: 'models' },
      ),
    ).toBe(true);
    expect(
      isConnectReturnOwned(
        { sourceKey: 'bot:main', fromComposerSend: true, openedAtMode: 'unconfigured', visitSeq: 3 },
        { currentSourceKey: 'bot:helper-1', visitSeq: 4, settingsSection: 'models' },
      ),
    ).toBe(false);
    expect(
      isConnectReturnOwned(
        { sourceKey: 'bot:main', fromComposerSend: true, openedAtMode: 'unconfigured', visitSeq: 3 },
        { currentSourceKey: 'bot:main', visitSeq: 3, settingsSection: undefined },
      ),
    ).toBe(false);
    expect(
      canSkipOnboardingView({
        isMain: true,
        userMessageCount: 0,
        availability: { mode: 'unconfigured', canRun: false },
        skipped: false,
      }),
    ).toBe(true);
    expect(
      canSkipOnboardingView({
        isMain: true,
        userMessageCount: 0,
        availability: { mode: 'unavailable', canRun: false },
        skipped: false,
      }),
    ).toBe(false);
    expect(MODEL_CONNECTED_TOAST).toBe('模型已连接，可以发送了');
  });

  it('renders truthful empty connections note and return notice in ModelPanel without simulation claims', () => {
    const emptyState: ModelState = {
      connections: [],
      routing: {},
      liveLimit: 100,
      liveUsed: 0,
      budget: { dailyLiveRequests: 100, perTaskRequests: 12 },
      login: { status: 'idle' },
      free: { available: false, status: 'disconnected' },
    };
    const overviewHtml = renderToStaticMarkup(createElement(ConnectionsOverview, { state: emptyState }));
    expect(overviewHtml).not.toContain('模拟模式');
    expect(overviewHtml).toContain('连接模型服务');

    const settingsHtml = renderToStaticMarkup(
      createElement(
        SettingsContext.Provider,
        {
          value: {
            theme: 'light',
            onTheme: () => true,
            appearance: { light: 'dailybot', dark: 'dailybot', custom: [] },
            onAppearance: () => true,
            onPreview: noop,
            showAll: false,
            onToggleShowAll: noop,
            onModelsChanged: noop,
            modelReturnNotice: RETURN_TO_SEND_NOTICE,
          },
        },
        createElement(UsageSettings, { view: 'models' }),
      ),
    );
    expect(settingsHtml).toContain(RETURN_TO_SEND_NOTICE);
  });
});
