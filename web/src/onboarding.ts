import type { ModelAvailability, ModelMode } from './api';

export const WELCOME_HEADING = '让 Daily 开始为你工作';
export const WELCOME_BODY = '整理资料、持续跟进，把结果带回这里。';
export const CONNECT_MODEL_LABEL = '连接模型服务';
export const SKIP_ONBOARDING_LABEL = '稍后设置';
export const MODEL_CONNECTED_TOAST = '模型已连接，可以发送了';
export const RETURN_TO_SEND_NOTICE = '连接后返回这里发送';
export const CHECK_MODEL_SERVICE_LABEL = '检查模型服务';

const ONBOARDING_SKIP_STORAGE_KEY = 'dailybot.onboarding.skipped.v1';

export type PendingConnectReturn = {
  sourceKey: string;
  fromComposerSend: boolean;
  openedAtMode: ModelMode;
  visitSeq: number;
};

export type ConnectOwnershipState = {
  currentSourceKey: string;
  visitSeq: number;
  settingsSection?: string;
};

/** Persist lightweight onboarding dismissal so browse/create/draft stays uninterrupted. */
export function readOnboardingSkipped(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(ONBOARDING_SKIP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeOnboardingSkipped(skipped: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (skipped) localStorage.setItem(ONBOARDING_SKIP_STORAGE_KEY, '1');
    else localStorage.removeItem(ONBOARDING_SKIP_STORAGE_KEY);
  } catch {
    // Ignore storage errors in sandboxed/private contexts.
  }
}

/** First-run concise welcome appears only for empty main chat while explicitly unconfigured. */
export function canSkipOnboardingView(input: {
  isMain: boolean;
  userMessageCount: number;
  availability?: ModelAvailability;
  skipped: boolean;
  hasRunningTask?: boolean;
}): boolean {
  if (!input.isMain) return false;
  if (input.userMessageCount > 0) return false;
  if (input.hasRunningTask) return false;
  if (input.skipped) return false;
  return input.availability?.mode === 'unconfigured';
}

/** Return to originating composer only when user has neither closed Settings nor switched chats. */
export function isConnectReturnOwned(
  pending: PendingConnectReturn | undefined,
  current: ConnectOwnershipState,
): boolean {
  if (!pending) return false;
  if (current.settingsSection !== 'models') return false;
  if (current.visitSeq !== pending.visitSeq) return false;
  return current.currentSourceKey === pending.sourceKey;
}
