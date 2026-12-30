import { digestMarkdown } from '../../src/contracts/digest';
import { newRequestId } from './request-id';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CHAT_PAGE, CHAT_PAGE_MAX, MESSAGE_MAX, PLAN_NAME_MAX, PLAN_PROMPT_MAX,
  type BotActivity, type BotAttachment, type BotCapabilities, type BotDefinition, type ChatMessage, type LiveOutcome,
  type TaskRecord,
} from '../../src/contracts/domain';
import type { TaskStep } from '../../src/contracts/events.js';
import {
  api,
  ApiError,
  availabilityFromAdmissionError,
  availabilityFromMode,
  isModelAdmissionError,
  type ModelAvailability,
} from './api';
import { draftAlreadySent, readPendingSend, resendRequest, type ChatRequest } from './chat-send';
import { pendingFresh } from './pending-send';
import { clearSentDraft, readChatDraft, sameDraft, writeChatDraft } from './chat-draft';
import { marketChanged } from './market-changes';
import { APP_SOURCE_CHANGED, sameAppSource, type AppSource } from '../../src/contracts/app-source';
import { AppSourceChip, PriorAppSource } from './AppSourceChip';
import { workLink, type WorkLink } from '../../src/contracts/work-link';
import { articleLink } from '../../src/contracts/work-material';
import { MaterialButton } from './WorkMaterial';
import { WorkLinkHint } from './WorkLinkHint';
import { connectRequest, type ServiceDomain } from './app-intent';
import { issueInDraft } from './issue-watch';
import { BotCreate } from './BotCreate';
import { BotProfile } from './BotProfile';
import { retainBotList, type RailAction } from './bot-list';
import { ArchiveBotDialog } from './RailMenu';
import { dialogOpen, useFocusRescue, usePageEscape } from './modal';
import { settingsHash, settingsSectionFromHash, type SettingsSectionId } from './settings-hash';
import { SettingsContext, type SettingsHooks } from './settings-context';
import { SettingsEntry } from './SettingsEntry';
import type { RoutineDraft } from './BotDetails';
import { Header } from './Header';
import { SidePanel } from './SidePanel';
import type { PanelSection } from './panel';
import { panelEntry } from './panel-entry';
import type { Deliverable, DeliverableListing } from '../../src/contracts/deliverable';
import { ResultsPanel, type ResultFilters } from './ResultsPanel';
import type { HistoryBookmark } from './ResultHistory';
import { PageStage } from './PageStage';
import { rememberPageRevision, selectPageRevision, type PageRevisionTurn } from './page-live-version';
import { pageIntent, type PageDetail } from '../../src/contracts/pages';
import { deliverableFileName } from '../../src/contracts/deliverable';
import { InboxPanel } from './InboxPanel';
import type { InboxItem, UpcomingPlan } from '../../src/contracts/inbox';
import { linkNeedsWeb } from './capability-view';
import { Sidebar, useRailExpanded } from './Sidebar';
import { composing, onMac, shortcutFor } from '../../src/contracts/shortcuts';
import { ErrorBanner, isConnectionError } from './ErrorBanner';
import { coalesced, eventsTouch, subscribeProductEvents } from './events';
import { ChatStreams } from './chat-streams';
import { Icon } from './icons';
import { DelegationPicker, eligibleDelegationBots } from './Delegation';
import { ChatMessages, ConversationUpdates, type ReturnSummary, type Chat } from './ChatMessages';
import { taskOutcome, type PresentedTask } from './task-outcome';
import { isNearBottom } from './chat-timeline';
import { modelStatus, ModelStatusNote, SimulationStrip } from './ModelStatusNote';
import { firstPlaceholder, isStarterDraft, starterDraft, startersFor, withMaterial } from './starters';
import { taskDraft, type WorkTask } from './work-setup';
import { LibraryContextLine, type ContextNote } from './LibraryContextLine';
import { ACCEPTED_FILES, readLibraryFile } from './library-import';
import { LIBRARY_CONTEXT_NOTES, selectContextNotes } from '../../src/contracts/library-context';
import { LibraryChooser } from './LibraryChooser';
import { AttachmentChips } from './AttachmentChips';
import { ComposerMenu } from './ComposerMenu';
import { useComposerSources } from './ComposerSources';
import { ComposerQuote, RecallDialog } from './MessageActions';
import { ChatFind } from './ChatFind';
import { applyTheme, readAppearance, readTheme, saveAppearance, saveTheme } from './theme';
import type { ThemePalette } from './theme-palettes';
import { botFromOpenHash } from './shell';
import type { CommandDecision } from '../../src/computer/capability.js';
import type { GroupListing } from '../../src/contracts/group-chat';
import { GroupConversation, PageCompanion, pageCompanionFeedback } from './GroupConversation';
import { GroupDetails } from './GroupDetails';
import { GroupDialog } from './GroupDialog';
import { PendingPanel } from './PendingPanel';
import type { PendingItem, PendingTarget } from '../../src/tasks/pending';
import { CONNECT_TOAST_MS } from './ConnectModelDialog';
import {
  isConnectReturnOwned,
  MODEL_CONNECTED_TOAST,
  readOnboardingSkipped,
  RETURN_TO_SEND_NOTICE,
  writeOnboardingSkipped,
  type PendingConnectReturn,
} from './onboarding';
import type { Goal, GoalProgress } from '../../src/contracts/goals';
import type { GoalPlan } from './GoalsPanel';
import type { GoalBookmark } from './GoalDeliveryLinks';

const { Panel: BotDetails } = panelEntry(() => import('./BotDetails').then(module => module.BotDetails));
const { Panel: GoalsPanel, preload: prepareGoals } = panelEntry(() => import('./GoalsPanel').then(module => module.GoalsPanel));
const { Panel: ResultHistory, preload: prepareHistory } = panelEntry(() => import('./ResultHistory').then(module => module.ResultHistory));

// A failed request leaves the results unread, which is what the sidebar keeps showing; the next look retries.
function markBotSeen(botId: string) {
  void api(`/api/bots/${encodeURIComponent(botId)}/notifications/seen`, {}).catch(() => undefined);
}

type BotList = {
  bots: BotDefinition[];
  activity?: Record<string, BotActivity>;
  unseen?: Record<string, number>;
};

const COMPOSER_MIN_HEIGHT = 44;
const COMPOSER_MAX_HEIGHT = 120;
/** Matches the CSS breakpoint where the details panel becomes an overlay. */
const MOBILE_MAX_WIDTH = 800;
const DOWNLOAD_URL_LIFETIME_MS = 60_000;
// Leave room for the rest of the URL and request headers, including a paired device's cookie.
const STEP_QUERY_LIMIT = 7000;
/** A group is selected in the rail like an assistant, under this prefix (the messages table keys it the same way). */
const GROUP_PREFIX = 'group:';
const groupIdOf = (selected: string) => selected.startsWith(GROUP_PREFIX) ? selected.slice(GROUP_PREFIX.length) : undefined;

const NOT_IN_CHAT = '在聊天里没有找到这条回复，它可能已经撤回。';
const SOURCE_NOT_SENT = '消息未发送，草稿已保留。';
const OLDER_THAN_CHAT = `这条回复早于聊天能显示的最近 ${CHAT_PAGE_MAX} 条消息。成果可以在“成果”的预览与版本里看全文。`;
const CONTEXT_READ_FAILED = '资料刷新失败，当前列表可能未更新。稍后会自动重试。';
const RESULTS_CONNECTION_FAILED = '连接不到 Dailybot，请确认它在这台电脑上运行后刷新成果。';

type ResultsRead = {
  key: string;
  status: 'loading' | 'ready' | 'unavailable';
  deliverables?: DeliverableListing[];
  error?: string;
};
type InboxSnapshot = { items: InboxItem[]; upcoming: UpcomingPlan[] };
type InboxRead = {
  status: 'loading' | 'ready' | 'unavailable';
  snapshot?: InboxSnapshot;
  error?: string;
};
const INBOX_CONNECTION_FAILED = '连接不到 Dailybot，暂时无法读取计划结果。';

function resultConditionKey(query: string, filters: ResultFilters): string {
  return JSON.stringify([query.trim(), filters.botId, filters.from, filters.to]);
}

type QuoteDraft = ChatMessage & { digestItemIndex?: number };
type ChatRead = { sequence: number; botId: string; limit: number };
type StepRead = { taskId: string; active: boolean };
type StepWindow = { botId: string; tasks: Map<string, boolean> };
type OpenTargetRef = {
  botId: string;
  visit: number;
  generation: number;
};
type PendingOpen = OpenTargetRef & {
  taskId: string;
  kind?: PendingItem['kind'];
};
type GroupFocusTarget = OpenTargetRef & {
  taskId: string;
  part: 'assistant' | 'user';
};

function isMessageVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[inert], [hidden]')) return false;
  if (typeof element.checkVisibility === 'function') {
    return element.checkVisibility({ visibilityProperty: true });
  }
  return getComputedStyle(element).visibility !== 'hidden';
}

function currentOpenTarget(
  target: OpenTargetRef | undefined,
  currentBotId: string,
  currentVisit: number,
  currentGeneration: number,
): boolean {
  return Boolean(
    target
    && target.botId === currentBotId
    && target.visit === currentVisit
    && target.generation === currentGeneration,
  );
}

export function App() {
  const [bots, setBots] = useState<BotDefinition[]>([]);
  const [selected, setSelected] = useState(localStorage.getItem('dailybot.selected') ?? '');
  const [finding, setFinding] = useState(false);
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const [chat, setChat] = useState<Chat>(); const [creating, setCreating] = useState(false); const [editing, setEditing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // The assistant waiting for the user to confirm its archive, from the rail menu or 编辑助手.
  const [archiving, setArchiving] = useState<BotDefinition>();
  const [archivedFocus, setArchivedFocus] = useState<{ botId: string; visit: number }>();
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState('');
  // The side panel beside the chat shows one section at a time; undefined while closed.
  const [panel, setPanel] = useState<PanelSection>();
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [goalBusy, setGoalBusy] = useState(false);
  const loadGoalPlans = useCallback(async (botId: string) =>
    (await api<{ routines: GoalPlan[] }>(`/api/bots/${botId}/details`)).routines, []);
  const loadGoalProgress = useCallback((goalId: string) => api<GoalProgress>(`/api/goals/${goalId}/progress`), []);
  const [mobileNav, setMobileNav] = useState(false);
  const [delegationOpen, setDelegationOpen] = useState(false);
  const [startersOpen, setStartersOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [theme, setTheme] = useState(readTheme);
  const [appearance, setAppearance] = useState(readAppearance);
  const [previewPalette, setPreviewPalette] = useState<ThemePalette>();
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const effective = previewPalette
      ? { light: previewPalette.id, dark: previewPalette.id, custom: [previewPalette] }
      : appearance;
    const update = () => applyTheme(theme, effective);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [theme, appearance, previewPalette]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && !['dailybot.theme', 'dailybot.appearance'].includes(event.key)) return;
      const nextTheme = readTheme();
      const nextAppearance = readAppearance();
      setTheme(nextTheme);
      setAppearance(nextAppearance);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const closePlus = useCallback(() => setPlusOpen(false), []);
  const [library, setLibrary] = useState<ContextNote[]>([]);
  const savedResults = useMemo(() => new Set(library.flatMap(note => note.fromResult ? [note.fromResult.taskId] : [])), [library]);
  // undefined = the default (newest six); an array is the user's explicit choice for the next message only.
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>();
  const [chooserOpen, setChooserOpen] = useState(false);
  const [attachments, setAttachments] = useState<BotAttachment[]>([]);
  const [botDeliverables, setBotDeliverables] = useState<Record<string, Deliverable>>({});
  // 继续修改: the result the next message reworks.
  const [revision, setRevision] = useState<Deliverable>();
  const [results, setResults] = useState<ResultsRead>({ key: '', status: 'loading' });
  const [inbox, setInbox] = useState<InboxRead>({ status: 'loading' });
  const inboxRequest = useRef(0);
  useEffect(() => () => { inboxRequest.current += 1; }, []);
  const [resultsQuery, setResultsQuery] = useState('');
  const [resultsFilter, setResultsFilter] = useState<ResultFilters>({ botId: '', from: '', to: '' });
  const resultsRequest = useRef(0);
  const currentResults = results.key === resultConditionKey(resultsQuery, resultsFilter)
    ? results : { key: '', status: 'loading' as const };
  const resultControls = useRef({ panel, query: resultsQuery, filters: resultsFilter });
  resultControls.current = { panel, query: resultsQuery, filters: resultsFilter };
  const [reviewResult, setReviewResult] = useState<Deliverable>();
  const [activePage, setActivePage] = useState<PageDetail>();
  const activePageRef = useRef(activePage);
  activePageRef.current = activePage;
  const pageRevisionTurn = useRef<PageRevisionTurn | undefined>(undefined);
  const pageRequest = useRef(0);
  const loadingPage = useRef<{ taskId: string; request: number } | undefined>(undefined);
  const pendingPage = useRef<{ page: Deliverable; conversation: string; detail?: PageDetail } | undefined>(undefined);
  const [pageReturn, setPageReturn] = useState<GoalBookmark | HistoryBookmark>();
  const pageOpener = useRef<HTMLElement | null>(null);
  const pageScroll = useRef(0);
  const conversationBox = useRef<HTMLElement>(null);
  const composerArea = useRef<HTMLDivElement>(null);
  const [dockClearance, setDockClearance] = useState(180);

  const admittedPageTask = useRef<TaskRecord | undefined>(undefined);
  function trackPageRevision(task: TaskRecord) {
    const page = activePageRef.current?.deliverable;
    if (!page) return;
    pageRevisionTurn.current = rememberPageRevision(page, task);
    admittedPageTask.current = pageRevisionTurn.current ? task : undefined;
  }
  async function hydratePage(page: Deliverable, conversation = selectedRef.current, revisionOnly = false, loaded?: PageDetail) {
    const turn = pageRevisionTurn.current;
    const currentPage = activePageRef.current?.deliverable;
    const admitted = admittedPageTask.current;
    if (revisionOnly && (!turn || !currentPage || !admitted || currentPage.rootId !== turn.rootId
      || page.rootId !== turn.rootId || page.version <= currentPage.version)) return;
    if (!revisionOnly) {
      pageRevisionTurn.current = undefined;
      admittedPageTask.current = undefined;
    }
    const request = ++pageRequest.current;
    loadingPage.current = { taskId: page.taskId, request };
    cancelPendingOpen();
    setPanel(undefined);
    setFinding(false);
    setRevision(undefined);
    try {
      const detail = loaded ?? await api<PageDetail>(`/api/pages/${encodeURIComponent(page.id)}`);
      if (request !== pageRequest.current || selectedRef.current !== conversation) return;
      if (revisionOnly) {
        if (!currentPage || !admitted) return;
        const [parent, task] = await Promise.all([
          api<TaskRecord>(`/api/tasks/${encodeURIComponent(admitted.taskId)}`),
          api<TaskRecord>(`/api/tasks/${encodeURIComponent(detail.deliverable.taskId)}`),
        ]);
        if (request !== pageRequest.current || selectedRef.current !== conversation
          || pageRevisionTurn.current !== turn
          || !selectPageRevision(currentPage, turn, [parent], [detail.deliverable], [task])) return;
      }
      setPanel(undefined);
      activePageRef.current = detail;
      setActivePage(detail);
    } catch (e) {
      if (request === pageRequest.current) setError((e as Error).message);
    } finally {
      if (loadingPage.current?.request === request) loadingPage.current = undefined;
    }
  }
  function openChatPage(page: Deliverable) {
    setPageReturn(undefined);
    pageOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pageScroll.current = messagesBox.current?.scrollTop ?? 0;
    void hydratePage(page);
  }
  async function openPage(page: Deliverable) {
    setPageReturn(undefined);
    const request = ++pageRequest.current;
    if (!page.page && page.excluded !== false) {
      openResult(page);
      return;
    }
    const origin = selectedRef.current;
    pageOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pageScroll.current = messagesBox.current?.scrollTop ?? 0;
    try {
      let conversation = page.groupId ? `${GROUP_PREFIX}${page.groupId}` : page.botId;
      if (!page.groupId) {
        const task = await api<TaskRecord>(`/api/tasks/${encodeURIComponent(page.taskId)}`);
        if (request !== pageRequest.current) return;
        if (task.parentTaskId && task.origin === 'delegation') {
          const parent = await api<TaskRecord>(`/api/tasks/${encodeURIComponent(task.parentTaskId)}`);
          conversation = parent.botId;
        }
      }
      if (request !== pageRequest.current || selectedRef.current !== origin) return;
      if (conversation !== selectedRef.current) {
        pendingPage.current = { page, conversation };
        switchBot(conversation);
      } else {
        void hydratePage(page, conversation);
      }
    } catch (e) {
      if (request === pageRequest.current) setError((e as Error).message);
    }
  }
  const updateOpenPage = useCallback((page: Deliverable) => {
    void hydratePage(page, selectedRef.current, true);
  }, []);
  // Goal rows and comparisons identify a specific, already verified edition. An old chat card can point to a newer revision.
  const openDeliveryPage = useCallback((detail: PageDetail, bookmark: GoalBookmark | HistoryBookmark) => {
    if (selected !== selectedRef.current) return;
    const page = detail.deliverable;
    const conversation = page.botId;
    pageOpener.current = null;
    pageScroll.current = messagesBox.current?.scrollTop ?? 0;
    if (conversation !== selectedRef.current) {
      pendingPage.current = { page, conversation, detail };
      switchBot(conversation);
      setPanel(undefined);
    } else {
      void hydratePage(page, conversation, false, detail);
    }
    setPageReturn(bookmark);
  }, [selected]);
  function closePage() {
    pageRequest.current += 1;
    pageRevisionTurn.current = undefined;
    admittedPageTask.current = undefined;
    activePageRef.current = undefined;
    setActivePage(undefined);
    if (pageReturn && 'goalId' in pageReturn) setPanel('goals');
    else if (pageReturn) {
      setReviewResult(pageReturn.result);
      setPanel('results');
    }
    requestAnimationFrame(() => {
      messagesBox.current?.scrollTo({ top: pageScroll.current, behavior: 'instant' });
      if (resultControls.current.panel) return;
      const opener = pageOpener.current;
      if (opener?.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true });
      else conversationBox.current?.focus({ preventScroll: true });
    });
  }
  async function exportPage(format: 'md' | 'html') {
    if (!activePage) throw new Error('没有打开的文档');
    const page = activePage.deliverable;
    const response = await fetch(`/api/pages/${encodeURIComponent(page.id)}/download?format=${format}`);
    if (!response.ok) throw new Error('文档下载失败，请重试。');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = deliverableFileName(page.title, page.version, new Date(page.createdAt)).replace(/\.md$/u, `.${format}`);
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
  }
  useLayoutEffect(() => {
    const dock = composerArea.current;
    if (!activePage || !dock) return;
    const measure = () => setDockClearance(Math.ceil(dock.getBoundingClientRect().height) + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [activePage, selected]);
  const [pendingOpen, setPendingOpen] = useState<PendingOpen>();
  const chatVisit = useRef(0);
  const openGeneration = useRef(0);
  // The chat shows its latest CHAT_PAGE messages; opening an older reply widens it for this assistant until switching.
  const chatLimit = useRef(CHAT_PAGE);
  const chatPath = (id: string) => `/api/bots/${id}/chat${chatLimit.current > CHAT_PAGE ? `?limit=${chatLimit.current}` : ''}`;
  const chatAsked = useRef(0);
  const chatShown = useRef(0);
  const chatStaleBefore = useRef(0);
  const earlierRead = useRef(0);
  const keepPlace = useRef<{ height: number; top: number; count: number } | undefined>(undefined);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  function beginChatRead(botId: string): ChatRead {
    return { sequence: ++chatAsked.current, botId, limit: chatLimit.current };
  }
  function currentChatRead(read: ChatRead) {
    return read.sequence > chatStaleBefore.current && selectedRef.current === read.botId;
  }
  // A smaller page cannot undo widened history, and an older snapshot cannot undo one already shown.
  function acceptChatRead(read: ChatRead) {
    if (!currentChatRead(read) || read.sequence <= chatShown.current || read.limit < chatLimit.current) return false;
    chatShown.current = read.sequence;
    return true;
  }
  function invalidateChatReads() {
    // Bot identity alone cannot distinguish a visit left and reopened before its old request returns.
    chatShown.current = chatAsked.current;
    chatStaleBefore.current = chatAsked.current;
  }
  // A result said in a group opens there, at its message.
  const [groupFocus, setGroupFocus] = useState<GroupFocusTarget>();
  const clearGroupFocus = useCallback(() => setGroupFocus(undefined), []);
  function cancelPendingOpen() {
    openGeneration.current += 1;
    setPendingOpen(undefined);
    setGroupFocus(undefined);
  }
  const [contextLoading, setContextLoading] = useState(false);
  const contextVisit = useRef({ sequence: 0, active: false });
  const contextAsked = useRef(0);
  const contextSettled = useRef(0);
  const retryContext = useRef(false);
  function currentContextVisit(id: string, visit: number) {
    return contextVisit.current.active && contextVisit.current.sequence === visit && selectedRef.current === id;
  }
  function invalidateContextReads() {
    contextSettled.current = ++contextAsked.current;
  }
  function leaveContextVisit() {
    retryContext.current = false;
    contextVisit.current.active = false;
    contextVisit.current.sequence += 1;
    invalidateContextReads();
  }
  const globalAsked = useRef(0);
  const globalSettled = useRef(0);
  const globalStaleBefore = useRef(0);
  function currentGlobalRead(request: number) {
    return request > globalStaleBefore.current && request >= globalSettled.current;
  }
  function acceptGlobalRead(request: number) {
    if (!currentGlobalRead(request) || request <= globalSettled.current) return false;
    globalSettled.current = request;
    return true;
  }
  function invalidateGlobalReads() {
    globalStaleBefore.current = ++globalAsked.current;
    globalSettled.current = globalAsked.current;
  }
  const [activity, setActivity] = useState<Record<string, BotActivity>>({});
  const [unseen, setUnseen] = useState<Record<string, number>>({});
  const [returnSummary, setReturnSummary] = useState<ReturnSummary>();
  const returnSummaryRequest = useRef(0);
  const returnSummaryBot = useRef<string | undefined>(undefined);
  const notificationOpenedBot = useRef<string | undefined>(undefined);
  const [webEnabled, setWebEnabled] = useState(true);
  const [routineDraft, setRoutineDraft] = useState<RoutineDraft & { fromResult?: Deliverable }>();
  const [pendingIssue, setPendingIssue] = useState<Extract<PendingItem, { kind: 'routine' }>>();
  const [importing, setImporting] = useState(false);
  const libraryInput = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useState(() => settingsSectionFromHash(location.hash));
  const [marketEntry, setMarketEntry] = useState<{
    repair?: AppSource;
    appId?: string; botId: string; original: string; cleaned?: string; link?: WorkLink; domain?: ServiceDomain; task?: WorkTask;
  }>();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // Empty until /api/status answers, so neither connected nor unconfigured welcome flashes on a guess.
  const [mode, setMode] = useState('');
  const [availability, setAvailability] = useState<ModelAvailability | undefined>(undefined);
  const availabilityRef = useRef(availability);
  availabilityRef.current = availability;
  const [onboardingSkipped, setOnboardingSkipped] = useState(() => readOnboardingSkipped());
  const [pendingConnectReturn, setPendingConnectReturn] = useState<PendingConnectReturn | undefined>(undefined);
  const pendingConnectReturnRef = useRef<PendingConnectReturn | undefined>(undefined);
  pendingConnectReturnRef.current = pendingConnectReturn;
  const modelStatusAsked = useRef(0);
  const modelStatusShown = useRef(0);
  const [groupReturnFocusTick, setGroupReturnFocusTick] = useState(0);
  // Only the host Mac may approve or stop commands; the host enforces it, this hides buttons that would get a 403.
  const [computerLocal, setComputerLocal] = useState(false);
  useEffect(() => {
    void api<{ local: boolean }>('/api/computer')
      .then(value => setComputerLocal(value.local))
      .catch(() => setComputerLocal(false));
  }, []);
  const [connectToast, setConnectToast] = useState('');
  const toastTimerRef = useRef<number | undefined>(undefined);
  const [retryingSimulationId, setRetryingSimulationId] = useState<string>();
  const simulationRetryIntents = useRef(new Map<string, string>());
  const simulationRetryPending = useRef(new Set<string>());
  useEffect(
    () => () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    },
    [],
  );
  const [retryingTaskId, setRetryingTaskId] = useState<string>(); const retryIntents = useRef(new Map<string,string>());
  const [draft, setDraft] = useState('');
  const [appSource, setAppSource] = useState<AppSource | null>();
  const displayedDraft = useRef<ReturnType<typeof readChatDraft>>(undefined);
  displayedDraft.current = { text: draft, noteIds: selectedNoteIds, appSource };
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [taskSteps, setTaskSteps] = useState<Record<string, TaskStep[]>>({});
  const [deltas, setDeltas] = useState<Record<string, string>>({});
  const [streams] = useState(() => new ChatStreams(setDeltas));
  const visibleDelegations = useRef(new Set<string>());
  useLayoutEffect(() => {
    streams.showing(chat?.bot.botId === selected ? chat.tasks : []);
    visibleDelegations.current = new Set(chat?.bot.botId === selected ? chat.delegatedTasks?.map(item => item.taskId) : []);
  }, [chat, selected, streams]);
  const stepReads = useRef(new Map<string, StepRead>());
  const stepWindow = useRef<StepWindow | undefined>(undefined);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const messageRequest = useRef({ fingerprint: '', id: newRequestId() });
  const messagesBox = useRef<HTMLDivElement>(null);
  const composerPlus = useRef<HTMLButtonElement>(null);
  const startersBox = useRef<HTMLDivElement>(null);
  const delegationBox = useRef<HTMLFormElement>(null);
  // A message that leaves the chat with focus on it (recalled) hands focus to the composer below.
  useFocusRescue(messagesBox);
  const [railExpanded, setRailExpanded] = useRailExpanded();
  const railExpandedNow = useRef(railExpanded);
  railExpandedNow.current = railExpanded;
  const railSearch = useRef<HTMLInputElement>(null);
  // Follow new content only while the reader is at the bottom, so reading history is not interrupted.
  const following = useRef(true);
  // Removing the previous chat clamps its scroll position; that is not the reader leaving the latest messages.
  const openingChat = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [cancellingTaskId, setCancellingTaskId] = useState<string>();
  const stoppingTasks = useRef(new Set<string>());
  // The message waiting for the user to confirm its recall.
  const [recalling, setRecalling] = useState<string>();
  const [recallBusy, setRecallBusy] = useState(false);
  // The message the next send replies to (回复); shown above the composer until sent or dropped.
  const [replyTo, setReplyTo] = useState<QuoteDraft>();
  const [liveOutcome, setLiveOutcome] = useState<LiveOutcome>();
  const [groups, setGroups] = useState<GroupListing[]>([]);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [editingGroup, setEditingGroup] = useState(false);
  // Bumped by product events while a group is open, so its conversation reloads like a chat does.
  const [groupTick, setGroupTick] = useState(0);
  const [groupRuns, setGroupRuns] = useState<TaskRecord[]>([]);

  const loadTaskSteps = useCallback(async (botId: string, batch: StepRead[], query: string) => {
    const result = await api<{ steps: TaskStep[] }>(`/api/bots/${botId}/steps?${query}`).catch(() => undefined);
    const received = new Map<string, TaskStep[]>();
    for (const read of batch) {
      // A new step or a new visit invalidates only its own pending read. Never cache an error or an unfinished run.
      if (stepReads.current.get(read.taskId) !== read) continue;
      if (!result || read.active) stepReads.current.delete(read.taskId);
      if (result) received.set(read.taskId, []);
    }
    if (!result || !received.size) return;
    for (const step of result.steps) received.get(step.taskId)?.push(step);
    setTaskSteps(previous => ({ ...previous, ...Object.fromEntries(received) }));
  }, []);
  const readSteps = useCallback(({ botId, tasks }: StepWindow, ids: Iterable<string> = tasks.keys()) => {
    let batch: StepRead[] = [];
    let query = '';
    for (const taskId of ids) {
      const active = tasks.get(taskId);
      if (active === undefined || stepReads.current.get(taskId)?.active === active) continue;
      const parameter = `taskId=${encodeURIComponent(taskId)}`;
      if (batch.length === CHAT_PAGE || query.length + parameter.length + 1 > STEP_QUERY_LIMIT) {
        void loadTaskSteps(botId, batch, query);
        query = '';
        batch = [];
      }
      const read = { taskId, active };
      stepReads.current.set(taskId, read);
      batch.push(read);
      query += (query ? '&' : '') + parameter;
    }
    if (batch.length) void loadTaskSteps(botId, batch, query);
  }, [loadTaskSteps]);
  const loadBotContext = useCallback(async (id: string) => {
    const visit = contextVisit.current.sequence;
    if (!currentContextVisit(id, visit)) return;
    const request = ++contextAsked.current;
    try {
      const [details, capabilities, pending] = await Promise.all([
        api<{ library: ContextNote[]; deliverables?: Deliverable[] }>(`/api/bots/${id}/details`),
        api<BotCapabilities>(`/api/bots/${id}/capabilities`),
        api<{ attachments: BotAttachment[] }>(`/api/bots/${id}/attachments`),
      ]);
      if (!currentContextVisit(id, visit) || request <= contextSettled.current) return;
      const deliverables = Object.fromEntries((details.deliverables ?? []).map(d => [d.taskId, d]));
      contextSettled.current = request;
      retryContext.current = false;
      setLibrary(details.library);
      setAttachments(pending.attachments);
      setBotDeliverables(deliverables);
      setWebEnabled(capabilities.web);
      setContextLoading(false);
      setError(previous => previous === CONTEXT_READ_FAILED ? '' : previous);
    } catch {
      if (!currentContextVisit(id, visit) || request < contextSettled.current) return;
      contextSettled.current = request;
      setContextLoading(false);
      retryContext.current = true;
      setError(CONTEXT_READ_FAILED);
    }
  }, []);
  // A sidebar refresh may win the first race while the model status is still loading.
  function showLists(next: BotList, groups: GroupListing[], pending: PendingItem[], goals: Goal[]) {
    setBots(previous => retainBotList(previous, next.bots));
    setActivity(next.activity ?? {});
    setUnseen(next.unseen ?? {});
    setGroups(groups);
    setPending(pending);
    setGoals(goals);
    const id = selectedRef.current;
    const groupId = groupIdOf(id);
    if (groupId && groups.some(item => item.group.groupId === groupId)) return;
    if (next.bots.some(bot => bot.botId === id)) return;
    const fallback = next.bots.find(bot => bot.isMain)?.botId ?? next.bots[0]?.botId;
    if (fallback) switchBot(fallback);
  }
  const refreshActivity = useCallback(async () => {
    const request = ++globalAsked.current;
    try {
      const [next, listed, waiting, kept] = await Promise.all([
        api<BotList>('/api/bots'), api<{ groups: GroupListing[] }>('/api/groups'), api<{ items: PendingItem[] }>('/api/pending'),
        api<{ goals: Goal[] }>('/api/goals'),
      ]);
      if (!acceptGlobalRead(request)) return;
      showLists(next, listed.groups, waiting.items, kept.goals);
    } catch (e) {
      if (!currentGlobalRead(request)) return;
      globalSettled.current = request;
      setError((e as Error).message);
    }
  }, []);
  const refreshGlobal = useCallback(async () => {
    const request = ++globalAsked.current;
    const statusRequest = ++modelStatusAsked.current;
    try {
      const [next, status, listed, waiting, kept] = await Promise.all([
        api<BotList>('/api/bots'),
        api<{
          modelRequests: number;
          mode: string;
          modelAvailability?: ModelAvailability;
          lastLiveOutcome?: LiveOutcome;
        }>('/api/status'),
        api<{ groups: GroupListing[] }>('/api/groups'),
        api<{ items: PendingItem[] }>('/api/pending'),
        api<{ goals: Goal[] }>('/api/goals'),
      ]);
      // Sidebar reads have no model status. Only an invalidation or a fresher status can supersede this one.
      if (request > globalStaleBefore.current) acceptModelStatus(status, statusRequest);
      if (acceptGlobalRead(request)) {
        showLists(next, listed.groups, waiting.items, kept.goals);
        setError(previous => isConnectionError(previous) ? '' : previous);
      }
    } catch (e) {
      if (currentGlobalRead(request)) {
        globalSettled.current = request;
        setError((e as Error).message);
      }
    }
  }, []);
  // withContext: also re-read the assistant's library, results, capabilities and attachments.
  const refreshConversation = useCallback(async (withContext: boolean) => {
    const id = selectedRef.current;
    if (groupIdOf(id)) {
      setGroupTick(tick => tick + 1);
      return;
    }
    if (!id) return;
    const read = beginChatRead(id);
    try {
      const chatRead = api<Chat>(chatPath(id));
      if (withContext || (retryContext.current && contextAsked.current === contextSettled.current)) void loadBotContext(id);
      const value = await chatRead;
      if (!acceptChatRead(read)) return;
      const navigation = localStorage.getItem('dailybot.navigation');
      if (navigation) {
        try {
          const intent = JSON.parse(navigation) as { taskId: string; originBotId: string };
          const task = value.tasks.find(t => t.taskId === intent.taskId);
          if (task?.status === 'succeeded' && task.createdBotId && selectedRef.current === intent.originBotId) {
            localStorage.setItem('dailybot.selected', task.createdBotId);
            localStorage.removeItem('dailybot.navigation');
            switchBot(task.createdBotId);
            return;
          }
          if (task && ['succeeded', 'failed', 'cancelled'].includes(task.status)) localStorage.removeItem('dailybot.navigation');
        } catch { localStorage.removeItem('dailybot.navigation'); }
      }
      setChat(value);
      const page = activePageRef.current?.deliverable;
      const updated = page && selectPageRevision(
        page, pageRevisionTurn.current, value.tasks, value.pages ?? [], value.delegatedTasks,
      );
      if (updated) updateOpenPage(updated);
    } catch (e) {
      if (currentChatRead(read) && read.sequence >= chatShown.current) {
        stepWindow.current = undefined; // Retry the missed snapshot even if only step events follow.
        streams.discardWaiting();
        setError((e as Error).message);
      }
    }
  }, [loadBotContext, streams]);
  const refresh = useCallback(async (withContext = true, initial = false) => {
    if (initial) {
      // The conversation's mount already reads its chat and context. A pending handoff needs the initial list first.
      await refreshGlobal();
      if (localStorage.getItem('dailybot.navigation')) await refreshConversation(withContext);
      return;
    }
    // A slow sidebar or budget check should never stand between an accepted message and its chat bubble.
    await Promise.all([refreshConversation(withContext), refreshGlobal()]);
  }, [refreshConversation, refreshGlobal]);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const resetTimer = (connected: boolean) => {
      if (timer) window.clearInterval(timer);
      const intervalMs = connected ? 30000 : 800;
      // With a live stream, only a failed context read needs another attempt on the safety poll.
      timer = window.setInterval(() => {
        if (!document.hidden) void refresh(!connected);
      }, intervalMs);
    };

    void refresh(false, true);
    resetTimer(false);

    // A task's run sends many events in a few seconds; each burst shares one reload instead of one reload per batch.
    // Steps and progress of a running task change nothing in the assistant's context; only these events can.
    let contextChanged = false;
    let conversationChanged = false;
    const changedSteps = new Set<string>();
    const reload = coalesced(async () => {
      if (!active) return;
      // Step events have no botId. Only the open timeline and sidebar activity can change with a step alone.
      const view = stepWindow.current;
      const stepsOnly = !conversationChanged && !retryContext.current && view?.botId === selectedRef.current;
      if (stepsOnly) readSteps(view, changedSteps);
      changedSteps.clear();
      const withContext = contextChanged;
      contextChanged = conversationChanged = false;
      if (stepsOnly) await refreshGlobal();
      else await refresh(withContext);
    });
    const reloadActivity = coalesced(() => refreshActivity());
    const unsubscribe = subscribeProductEvents({
      onDelta(delta) {
        if (!active) return;
        streams.delta(delta);
      },
      onEvents(events) {
        if (!active) return;
        streams.events(events, selectedRef.current);
        let shouldRefresh = false;
        let shouldRefreshActivity = false;
        for (const e of events) {
          if (e.taskId && (e.type === 'step.updated' || e.type === 'task.updated')) {
            stepReads.current.delete(e.taskId);
          }
          if (e.type === 'message.recalled') {
            if (typeof e.data.messageId === 'string') dropQuoteOf(e.data.messageId);
            if (e.taskId) discardRecalledSource(e.taskId);
          }
          const settled = e.type === 'task.updated' && ['succeeded', 'failed', 'cancelled'].includes(String(e.data?.status));
          // Saving or unsaving a result elsewhere arrives as a task update that carries the deliverable.
          const resultSaved = e.type === 'task.updated' && typeof e.data?.deliverableId === 'string';
          // A group's tasks belong to its host and members, so any task or card change may be the open group's.
          const groupOpen = groupIdOf(selectedRef.current) !== undefined;
          if (
            eventsTouch([e], { botId: selectedRef.current }) ||
            (e.type === 'task.updated' && e.taskId && visibleDelegations.current.has(e.taskId)) ||
            e.type === 'bot.updated' ||
            e.type === 'settings.updated' ||
            e.type === 'group.updated' ||
            (e.type === 'task.updated' && pageRevisionTurn.current !== undefined) ||
            // A member's command card arrives as command.updated under the host's id, not the group's.
            (groupOpen && (e.type === 'task.updated' || e.type === 'proposal.updated' || e.type === 'command.updated'))
          ) {
            if (e.type === 'step.updated' && e.taskId) changedSteps.add(e.taskId);
            else conversationChanged = true;
            if (settled || resultSaved || e.type === 'library.updated' || e.type === 'bot.updated' || e.type === 'settings.updated') {
              contextChanged = true;
            }
            shouldRefresh = true;
          } else if (
            e.type === 'task.updated' || e.type === 'notification.updated' || e.type === 'proposal.updated' ||
            e.type === 'command.updated' || e.type === 'question.updated' || e.type === 'goal.updated' || e.type === 'routine.updated'
          ) {
            // Another Bot's update refreshes the sidebar, pending cards and goals without reloading the open chat.
            shouldRefreshActivity = true;
          }
        }
        if (shouldRefreshActivity && !shouldRefresh) reloadActivity();
        if (shouldRefresh) reload();
      },
      onReset() {
        if (!active) return;
        stepWindow.current = undefined;
        stepReads.current.clear();
        setTaskSteps({});
        streams.reset();
        void refresh();
      },
      onConnection(connected) {
        if (!active) return;
        streams.connection(connected);
        resetTimer(connected);
      },
    });

    return () => {
      invalidateGlobalReads();
      active = false;
      if (timer) window.clearInterval(timer);
      unsubscribe();
      streams.reset();
    };
  }, [refresh, refreshActivity, refreshGlobal, readSteps, streams]);

  useEffect(() => {
    if (!chat || chat.bot.botId !== selected) return;
    // A scoped read can succeed before a model fails. Its original message still needs the receipt.
    const visible = new Set<string>();
    for (const message of chat.messages) {
      if (!message.taskId) continue;
      if (message.role === 'assistant') visible.add(message.taskId);
    }
    const stopped = chat.tasks.filter(task => task.appSource && !task.messageRecalledAt
      && (task.status === 'failed' || task.status === 'cancelled'));
    if (stopped.length) {
      const ids = new Set(stopped.map(task => task.taskId));
      for (const message of chat.messages) {
        if (message.taskId && !message.recalledAt && ids.has(message.taskId)) visible.add(message.taskId);
      }
    }
    const tasks = new Map<string, boolean>();
    for (const { taskId, status } of chat.tasks) {
      const active = status === 'queued' || status === 'running';
      if (active || visible.has(taskId)) tasks.set(taskId, active);
    }
    stepWindow.current = { botId: selected, tasks };
    readSteps(stepWindow.current);
    return () => { stepWindow.current = undefined; };
  }, [chat, selected, readSteps]);
  // The heading and composer must change together. A passive effect can expose the previous chat's
  // text, quote and material choices under the new assistant's name until the next paint.
  useLayoutEffect(() => {
    const saved = readChatDraft(localStorage, selected);
    setReplyTo(undefined);
    setDraft(saved.text);
    setSelectedNoteIds(saved.noteIds);
    setAppSource(saved.appSource);
    localStorage.setItem('dailybot.selected', selected);
  }, [selected]);
  useEffect(() => {
    leaveContextVisit();
    contextVisit.current.active = true;
    // Before this assistant's first fetch: a widened page belonged to the chat just left.
    chatLimit.current = CHAT_PAGE;
    invalidateChatReads();
    keepPlace.current = undefined;
    earlierRead.current = 0;
    setLoadingEarlier(false);
    setPendingOpen(previous => (
      currentOpenTarget(previous, selected, chatVisit.current, openGeneration.current) ? previous : undefined
    ));
    setGroupFocus(previous => (
      currentOpenTarget(previous, selected, chatVisit.current, openGeneration.current) ? previous : undefined
    ));
    openingChat.current = true;
    setChat(undefined);
    stepReads.current.clear();
    setTaskSteps({});
    pageRevisionTurn.current = undefined;
    admittedPageTask.current = undefined;
    activePageRef.current = undefined;
    setActivePage(undefined);
    const requestedPage = pendingPage.current;
    pendingPage.current = undefined;
    if (requestedPage?.conversation === selected) void hydratePage(requestedPage.page, selected, false, requestedPage.detail);
    setDelegationOpen(false);
    // An assistant's page has no place beside a group, nor a group's page beside an assistant.
    const isGroup = groupIdOf(selected) !== undefined;
    setPanel(previous => (isGroup ? previous === 'assistant' : previous === 'group') ? undefined : previous);
    if (selected && !groupIdOf(selected)) {
      const id = selected;
      // The material and web capability belong to this Bot: load them now rather than at the next poll, and
      // say so meanwhile instead of showing the previous Bot's preview or no preview at all.
      setContextLoading(true);
      void loadBotContext(id);
      const read = beginChatRead(id);
      void api<Chat>(chatPath(id))
        .then(value => { if (acceptChatRead(read)) setChat(value); })
        .catch(e => {
          if (currentChatRead(read) && read.sequence >= chatShown.current) setError((e as Error).message);
        });
    }
    return leaveContextVisit;
  }, [selected, loadBotContext]);
  const current = bots.find(b => b.botId === selected);
  const showingChat = current && chat?.bot.botId === selected;
  const scrollToLatest = useCallback(() => {
    const box = messagesBox.current;
    if (!box) return;
    following.current = true;
    setShowJump(false);
    // Instant, so the scroll events of a smooth animation cannot read as the reader leaving the bottom.
    box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
  }, []);
  const runningCount = chat?.tasks.filter(t => ['queued', 'running'].includes(t.status)).length ?? 0;
  const lastHeight = useRef(0);
  function showEarlier() {
    const box = messagesBox.current;
    if (!chat) return;
    const id = chat.bot.botId;
    chatLimit.current = Math.max(chatLimit.current, Math.min(CHAT_PAGE_MAX, chat.messages.length + CHAT_PAGE));
    setLoadingEarlier(true);
    following.current = false;
    if (box) keepPlace.current = { height: box.scrollHeight, top: box.scrollTop, count: chat.messages.length };
    const read = beginChatRead(id);
    earlierRead.current = read.sequence;
    void api<Chat>(chatPath(id))
      .then(value => { if (acceptChatRead(read)) setChat(value); })
      .catch(e => {
        if (!currentChatRead(read) || earlierRead.current !== read.sequence) return;
        keepPlace.current = undefined;
        if (read.sequence >= chatShown.current) setError((e as Error).message);
      })
      .finally(() => {
        if (!currentChatRead(read) || earlierRead.current !== read.sequence) return;
        earlierRead.current = 0;
        setLoadingEarlier(false);
      });
  }
  useLayoutEffect(() => {
    const box = messagesBox.current;
    const place = keepPlace.current;
    // A refresh sent before the click can land first with the same page; keep the place for the longer one.
    if (!box || !place || (chat?.messages.length ?? 0) <= place.count) return;
    keepPlace.current = undefined;
    // Instant: the chat scrolls smoothly by default, and an animation would start from the old place.
    box.scrollTo({ top: box.scrollHeight - place.height + place.top, behavior: 'instant' });
    // Earlier messages are not new ones: no 跳到最新 for them.
    lastHeight.current = box.scrollHeight;
    // The control that was clicked may be gone (everything loaded); the keyboard stays in the chat.
    if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
  }, [chat]);
  useEffect(() => {
    const box = messagesBox.current;
    // The selected chat and its steps can arrive before the list that mounts the message rows.
    if (!box || !showingChat || selected !== selectedRef.current) return;
    if (openingChat.current) {
      openingChat.current = false;
      following.current = true;
      if (!chat?.messages.length) box.scrollTo({ top: 0, behavior: 'instant' });
    }
    if (activePage) return;
    // A welcome screen starts at its heading. Leave scrolling to the user until the first message arrives.
    if (!chat?.messages.length) {
      setShowJump(false);
      return;
    }
    if (following.current) scrollToLatest();
    else if (box.scrollHeight > lastHeight.current) setShowJump(true);
    lastHeight.current = box.scrollHeight;
  }, [showingChat, selected, chat?.messages.length, runningCount, deltas, taskSteps, scrollToLatest]);
  useEffect(() => {
    following.current = true; setStartersOpen(false); setLibrary([]); setWebEnabled(true);
    setChooserOpen(false); setAttachments([]);
    setRevision(previous => previous?.botId === selected ? previous : undefined);
  }, [selected]);
  useEffect(() => {
    if (!revision || revision.botId !== selected) return;
    const frame = requestAnimationFrame(() => composerInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [revision, selected]);
  function onMessagesScroll() {
    const box = messagesBox.current;
    if (!box || openingChat.current || !chat?.messages.length) return;
    following.current = isNearBottom(box);
    if (!following.current) {
      // Reading back up keeps what is already loaded: a refresh must not take away the messages in view, and one
      // already sent for the first page is dropped by refresh()'s check against this limit.
      chatLimit.current = Math.max(chatLimit.current, Math.min(CHAT_PAGE_MAX, chat?.messages.length ?? CHAT_PAGE));
      return;
    }
    setShowJump(false);
    // Earlier messages were for reading back; at the latest ones, refreshes go back to asking for the first page.
    // Not while earlier messages load or an older reply is being opened: the widened page is still on its way.
    if (!keepPlace.current && !pendingOpen) chatLimit.current = CHAT_PAGE;
  }
  async function recallMessage() {
    if (!recalling || !current) return;
    setRecallBusy(true);
    setError('');
    try {
      await api(`/api/bots/${current.botId}/messages/${recalling}/recall`, {});
      setRecalling(undefined);
      dropQuoteOf(recalling);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRecallBusy(false);
    }
  }
  const cancelRecall = useCallback(() => setRecalling(undefined), []);
  async function reactToMessage(messageId: string, emoji: string | null) {
    if (!current) return;
    setError('');
    try {
      await api(`/api/bots/${current.botId}/messages/${messageId}/reaction`, { emoji }, 'PUT');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function replyToMessage(message: ChatMessage, digestItemIndex?: number) {
    const item = digestItemIndex === undefined ? undefined
      : chat?.tasks.find(task => task.taskId === message.taskId)?.digest?.[digestItemIndex];
    setReplyTo({ ...message, ...(item ? { digestItemIndex, content: digestMarkdown([item]) } : {}) });
    composerInput.current?.focus();
  }
  // A recalled message cannot be quoted any more, so a reply waiting on it leaves the composer.
  const dropQuoteOf = useCallback((messageId: string) => {
    setReplyTo(previous => (previous?.id === messageId ? undefined : previous));
  }, []);
  // A recall on another client can race a Page request or a batch of running step updates.
  function discardRecalledSource(taskId: string) {
    stepWindow.current?.tasks.delete(taskId);
    stepReads.current.delete(taskId);
    setTaskSteps(previous => {
      if (!previous[taskId]) return previous;
      const next = { ...previous };
      delete next[taskId];
      return next;
    });
    setRevision(previous => previous?.taskId === taskId ? undefined : previous);
    if (pendingPage.current?.page.taskId === taskId) pendingPage.current = undefined;
    const loading = loadingPage.current;
    if (loading?.taskId === taskId && loading.request === pageRequest.current) pageRequest.current++;
    if (activePageRef.current?.deliverable.taskId !== taskId) return;
    pageRevisionTurn.current = undefined;
    admittedPageTask.current = undefined;
    activePageRef.current = undefined;
    setActivePage(undefined);
    setPageReturn(undefined);
    setError('原消息已撤回，文档已关闭。');
  }
  async function cancelTask(id: string) {
    // A specialist still winding down must not block stopping its parent or another conversation.
    if (stoppingTasks.current.has(id)) return;
    stoppingTasks.current.add(id);
    setCancellingTaskId(id);
    setError('');
    try {
      await api(`/api/tasks/${id}/cancel`, {});
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      stoppingTasks.current.delete(id);
      setCancellingTaskId(current => current === id ? undefined : current);
    }
  }
  useEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    input.style.height = `${COMPOSER_MIN_HEIGHT}px`;
    input.style.height = `${Math.min(COMPOSER_MAX_HEIGHT, Math.max(COMPOSER_MIN_HEIGHT, input.scrollHeight))}px`;
  }, [draft]);
  // The plan editor can belong to a different assistant. Do not move the chat or reset its next-message inputs.
  const draftOwner = routineDraft?.goal?.botId ?? routineDraft?.fromResult?.botId ?? routineDraft?.fromComposer;
  const detailsBot = draftOwner ? bots.find(bot => bot.botId === draftOwner) : current;
  const separateDraft = Boolean(routineDraft && (routineDraft.goal || routineDraft.fromComposer || draftOwner !== selected));
  const selectedGroupId = groupIdOf(selected);
  const selectedGroup = selectedGroupId ? groups.find(item => item.group.groupId === selectedGroupId) : undefined;
  const modalOpen = Boolean(
    mobileNav
    || creating
    || creatingGroup
    || (editingGroup && selectedGroup)
    || (editing && current)
    || archiving
    || recalling
    || settings,
  );
  useEffect(() => {
    if (modalOpen) cancelPendingOpen();
  }, [modalOpen]);
  // The panel stays open when another group is chosen; the previous group's runs must not show under its name.
  useEffect(() => { setGroupRuns([]); }, [selectedGroupId]);
  useEffect(() => {
    if (panel !== 'group' || !selectedGroupId) return;
    let live = true;
    void api<{ runs: TaskRecord[] }>(`/api/groups/${selectedGroupId}/runs`)
      .then(value => { if (live) setGroupRuns([...value.runs].reverse()); })
      .catch(e => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [panel, selectedGroupId, groupTick]);
  async function changeGroup(change: () => Promise<unknown>) {
    setError('');
    try {
      await change();
      await refreshActivity();
      setGroupTick(tick => tick + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const showGroupError = useCallback((message: string) => setError(message), []);
  function openGroupTask(taskId: string) {
    const botId = selectedRef.current;
    if (!groupIdOf(botId)) return;
    if (window.innerWidth <= MOBILE_MAX_WIDTH) setPanel(undefined);
    setGroupFocus({
      botId,
      taskId,
      part: 'user',
      visit: chatVisit.current,
      generation: ++openGeneration.current,
    });
  }
  function applyDraft(value: string, noteIds: string[] | undefined, source: AppSource | null | undefined) {
    setDraft(value);
    setSelectedNoteIds(noteIds);
    setAppSource(source);
    writeChatDraft(localStorage, selected, value, noteIds, source);
  }
  function updateDraft(value: string, noteIds = selectedNoteIds) {
    applyDraft(value, noteIds, appSource);
  }
  // Starters and 编辑后重发 hand over a draft; select its first 【…】 so typing or pasting replaces it.
  function insertDraft(value: string, source = appSource) {
    const opener = document.activeElement;
    applyDraft(value, selectedNoteIds, source);
    requestAnimationFrame(() => {
      const input = composerInput.current;
      if (!input || selectedRef.current !== selected || settingsRef.current) return;
      // A quick Tab or edit before the next paint takes priority. A closed dialog may restore its launcher meanwhile.
      if (input.value !== value || (opener?.isConnected && document.activeElement !== opener && document.activeElement !== document.body)) {
        return;
      }
      input.focus();
      const range = firstPlaceholder(value) ?? [value.length, value.length];
      input.setSelectionRange(range[0], range[1]);
    });
  }
  // A card's line goes after what is already typed instead of replacing it.
  const addDraft = (value: string) => insertDraft(draft.trim() ? `${draft.trimEnd()}\n${value}` : value);
  // If the original answer won the race, start a normal, editable follow-up. Never submit it for the user.
  function continueFinished(task: TaskRecord, message: ChatMessage, text: string) {
    const saved = readChatDraft(localStorage, selected);
    if (selectedRef.current !== task.botId || saved.text || saved.noteIds || saved.appSource !== undefined) return false;
    const result = botDeliverables[task.taskId];
    if (result && !result.excluded && result.botId === selected && !result.groupId) {
      reviseFrom(result);
      insertDraft(text);
    } else {
      replyToMessage(message);
      insertDraft(text, task.appSource);
    }
    return true;
  }
  const unfilled = firstPlaceholder(draft) !== undefined;
  // Quoting is optional context. Editing an existing result inherits its read scope at admission.
  const priorTaskId = revision?.taskId ?? replyTo?.taskId;
  const prior = useMemo(() => {
    if (activePage) return activePage.deliverable.botId === selected ? activePage : undefined;
    if (!priorTaskId || chat?.bot.botId !== selected) return;
    return chat.tasks.find(task => task.taskId === priorTaskId && task.botId === selected && !task.messageRecalledAt);
  }, [activePage, priorTaskId, selected, chat?.bot.botId, chat?.tasks]);
  const inherited = prior?.appSource && (activePage ? pageIntent(draft.trim()) === 'revise' : revision)
    ? prior.appSource : undefined;
  const sourceConflict = !!inherited && appSource !== undefined && !sameAppSource(inherited, appSource);
  const shownSource = appSource === undefined ? inherited : appSource;
  const issueWatch = useMemo(() => issueInDraft(draft, appSource), [draft, appSource]);
  const contextNotesForNextMessage = selectContextNotes(library, selectedNoteIds, LIBRARY_CONTEXT_NOTES - attachments.length);
  const hasMaterial = Boolean(shownSource || attachments.length || (selectedNoteIds && contextNotesForNextMessage.length));
  const startTask = (value: string) => insertDraft(starterDraft(draft, value, hasMaterial));
  function reviewPage(page: Deliverable) {
    openPanel('results');
    setReviewResult(page);
  }
  // Global results can be opened from any chat. Only the author can own a plan based on this exact edition.
  function scheduleFrom(task: TaskRecord, result: Deliverable) {
    if (!bots.some(bot => bot.botId === task.botId && bot.status === 'active')) {
      setError('来源助手不可用，请先恢复助手再创建计划。');
      return;
    }
    const name = result.title.slice(0, PLAN_NAME_MAX).replace(/[\uD800-\uDBFF]$/u, '').trim();
    openPanel('assistant');
    setRoutineDraft({
      name, prompt: task.prompt, fromResult: result, appSource: task.appSource, appSourceReceipt: task.appSourceReceipt,
      source: {
        taskId: task.taskId, title: name, createdAt: result.createdAt, version: result.version,
        snapshotNotes: task.librarySnapshot?.length ?? task.libraryContext?.length ?? 0,
      },
    });
  }
  function scheduleGoal(goal: Goal) {
    if (goal.status !== 'active' || !bots.some(bot => bot.botId === goal.botId && bot.status === 'active')) return;
    openPanel('assistant');
    setRoutineDraft({ name: goal.title, prompt: goal.deliverable, goal });
  }
  function returnFromPlan() {
    if (routineDraft?.fromComposer) {
      closePanel();
      requestAnimationFrame(() => composerInput.current?.focus());
    } else if (routineDraft?.goal) {
      openPanel('goals');
      setPageReturn({ goalId: routineDraft.goal.goalId });
    } else {
      openPanel('results');
      setReviewResult(routineDraft?.fromResult);
    }
  }
  // A file given in the chat is for the next message only; 保存为资料 moves it into the Library afterwards.
  async function addLibraryFile(file: File, replacement?: { before: string; after: string; requestId: string }) {
    if (!current || current.status !== 'active' || importing || (replacement && (sending || replacement.before !== draft))) {
      if (replacement) throw new Error('草稿已变化，请重新核对。');
      return;
    }
    const id = current.botId;
    const visit = contextVisit.current.sequence;
    setImporting(true);
    setError('');
    try {
      const parsed = await readLibraryFile(file);
      const body = 'kind' in parsed ? { fileName: parsed.fileName, bytes: parsed.bytes } : parsed;
      const attached = await api<BotAttachment>(`/api/bots/${id}/attachments`, {
        requestId: replacement?.requestId ?? newRequestId(), ...body,
      });
      if (currentContextVisit(id, visit)) {
        invalidateContextReads();
        setAttachments(previous => previous.some(item => item.id === attached.id) ? previous : [...previous, attached]);
        // A file read can finish after a user edits or changes the source. Use the latest draft for this visit.
        const live = displayedDraft.current;
        if (live) {
          const ready = replacement && replacement.before === live.text && live.appSource === undefined
            ? replacement.after : withMaterial(live.text);
          if (ready !== live.text) applyDraft(ready, live.noteIds, live.appSource);
        }
      }
    } catch (e) {
      if (replacement) throw e;
      if (currentContextVisit(id, visit)) setError((e as Error).message);
      return;
    } finally {
      setImporting(false);
    }
    // The write is acknowledged; a failed refresh must not undo it or keep the next upload busy.
    await loadBotContext(id);
  }
  async function keepAttachment(attachmentId: string) {
    if (!current) return;
    const id = current.botId;
    const visit = contextVisit.current.sequence;
    setError('');
    try {
      const note = await api<ContextNote>(`/api/bots/${id}/attachments/${attachmentId}/keep`, {});
      if (currentContextVisit(id, visit)) {
        invalidateContextReads();
        setAttachments(previous => previous.filter(item => item.id !== attachmentId));
        setLibrary(previous => previous.some(item => item.id === note.id) ? previous : [...previous, note]);
      }
    } catch (e) {
      if (currentContextVisit(id, visit)) setError((e as Error).message);
      return;
    }
    await loadBotContext(id);
  }
  async function discardAttachment(attachmentId: string) {
    if (!current) return;
    const id = current.botId;
    const visit = contextVisit.current.sequence;
    setError('');
    try {
      await api(`/api/bots/${id}/attachments/${attachmentId}`, {}, 'DELETE');
      if (currentContextVisit(id, visit)) {
        invalidateContextReads();
        setAttachments(previous => previous.filter(item => item.id !== attachmentId));
      }
    } catch (e) {
      if (currentContextVisit(id, visit)) setError((e as Error).message);
      return;
    }
    await loadBotContext(id);
  }
  function switchBot(id: string) {
    if (id !== selectedRef.current) {
      setPendingIssue(undefined);
      setRoutineDraft(undefined);
      setPageReturn(undefined);
      leaveContextVisit();
      invalidateChatReads();
      chatVisit.current += 1;
      cancelPendingOpen();
      openingChat.current = true;
      pageRequest.current += 1;
      pageRevisionTurn.current = undefined;
      admittedPageTask.current = undefined;
      activePageRef.current = undefined;
      setActivePage(undefined);
      selectedRef.current = id;
      pendingConnectReturnRef.current = undefined;
      setPendingConnectReturn(undefined);
    }
    setSelected(id);
    setMobileNav(false);
    setError('');
  }
  async function saveToLibrary(task: TaskRecord) {
    const id = task.botId;
    const visit = contextVisit.current.sequence;
    setError('');
    try {
      const note = await api<ContextNote>(`/api/bots/${id}/library/from-result`, { taskId: task.taskId });
      if (currentContextVisit(id, visit)) {
        invalidateContextReads();
        setLibrary(previous => previous.some(item => item.id === note.id) ? previous : [...previous, note]);
      }
    } catch (e) {
      if (currentContextVisit(id, visit)) setError((e as Error).message);
      return;
    }
    await loadBotContext(id);
  }
  function reviseFrom(deliverable: Deliverable) {
    // A group's result is reworked in its group, from the reply's own 继续修改.
    if (deliverable.groupId) {
      openResult(deliverable);
      return;
    }
    cancelPendingOpen();
    setPanel(undefined);
    if (deliverable.botId !== selectedRef.current) switchBot(deliverable.botId);
    setRevision(deliverable);
  }
  async function loadInbox() {
    const request = ++inboxRequest.current;
    setInbox(previous => ({ status: 'loading', snapshot: previous.snapshot }));
    try {
      const loaded = await api<{ items: InboxItem[]; upcoming: UpcomingPlan[] }>('/api/inbox');
      if (request !== inboxRequest.current) return;
      // A host from before the upcoming list sends none.
      setInbox({ status: 'ready', snapshot: { items: loaded.items, upcoming: loaded.upcoming ?? [] } });
    } catch (e) {
      if (request !== inboxRequest.current) return;
      const message = (e as Error).message;
      setInbox(previous => ({
        status: 'unavailable', snapshot: previous.snapshot,
        error: isConnectionError(message) ? INBOX_CONNECTION_FAILED : message,
      }));
    }
  }
  // Entering results reads the inbox once, including when returning from a document. Mark previous results
  // stale before paint. New plan results raise the unread total, while unchanged polls keep the same total.
  const unseenTotal = Object.values(unseen).reduce((sum, n) => sum + n, 0);
  useLayoutEffect(() => {
    if (panel === 'results') void loadInbox();
  }, [unseenTotal, panel]);
  // Each selection is filtered before its page limit, so recent candidates cannot hide an older saved result.
  async function loadResults(query: string, filters: ResultFilters = resultsFilter) {
    const request = ++resultsRequest.current;
    const key = resultConditionKey(query, filters);
    setResults(previous => ({
      key, status: 'loading',
      ...(previous.key === key ? { deliverables: previous.deliverables } : {}),
    }));
    try {
      const params = new URLSearchParams({ q: query.trim() });
      for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
      const pages = await Promise.all(['saved', 'candidate'].map(selection => {
        const selected = new URLSearchParams(params);
        selected.set('selection', selection);
        return api<{ deliverables: DeliverableListing[] }>(`/api/deliverables?${selected}`);
      }));
      if (request === resultsRequest.current) {
        const deliverables = pages.flatMap(page => page.deliverables);
        setResults({ key, status: 'ready', deliverables });
        if (deliverables.length && resultControls.current.panel === 'results') prepareHistory();
      }
    } catch (e) {
      if (request !== resultsRequest.current) return;
      const message = (e as Error).message;
      setResults(previous => ({
        key, status: 'unavailable',
        ...(previous.key === key ? { deliverables: previous.deliverables } : {}),
        error: isConnectionError(message) ? RESULTS_CONNECTION_FAILED : message,
      }));
    }
  }
  async function saveResult(task: TaskRecord, saved: boolean) {
    const { deliverable } = await api<{ deliverable: Deliverable }>(
      `/api/tasks/${encodeURIComponent(task.taskId)}/deliverable`, { saved },
    );
    if (selectedRef.current === task.botId) {
      setBotDeliverables(previous => ({ ...previous, [task.taskId]: deliverable }));
    }
    const latest = resultControls.current;
    if (latest.panel === 'results') await loadResults(latest.query, latest.filters);
  }
  function filterResults(filters: ResultFilters) {
    setResultsFilter(filters);
    void loadResults(resultsQuery, filters);
  }
  // One panel beside the chat: a header entry opens its section, and pressing the open one closes it.
  function openPanel(section: PanelSection) {
    cancelPendingOpen();
    setPendingIssue(undefined);
    setRoutineDraft(undefined);
    if (activePage) closePage();
    else pageRequest.current += 1;
    setPageReturn(undefined);
    setReviewResult(undefined);
    setPanel(section);
    if (section === 'results') {
      void loadResults(resultsQuery);
      if (panel === 'results') void loadInbox(); // Reopening inside the same section does not trigger the effect.
    }
  }
  function togglePanel(section: PanelSection) {
    if (panel === section) closePanel();
    else openPanel(section);
  }
  function closePanel() {
    pageRequest.current += 1;
    cancelPendingOpen();
    setPanel(undefined);
    setRoutineDraft(undefined);
  }
  function searchResults(query: string) {
    setResultsQuery(query);
    void loadResults(query);
  }
  // Opening a result from the panel switches Bot first; the message is scrolled to once that chat is on screen.
  // A result or a plan run: both open the reply in its chat.
  // A card opens in its chat, where it is decided; a group's card opens in its group.
  function openResult(deliverable: PendingTarget) {
    if (deliverable.kind === 'routine') {
      switchBot(deliverable.botId);
      openPanel('assistant');
      setPendingIssue(deliverable);
      return;
    }
    setPanel(undefined);
    if (deliverable.groupId) {
      const botId = `${GROUP_PREFIX}${deliverable.groupId}`;
      if (botId !== selectedRef.current) switchBot(botId);
      // A group's command card sits under the user's message; everything else under the host's reply.
      setGroupFocus({
        botId,
        taskId: deliverable.taskId,
        part: deliverable.kind === 'command' ? 'user' : 'assistant',
        visit: chatVisit.current,
        generation: ++openGeneration.current,
      });
      return;
    }
    if (deliverable.botId !== selectedRef.current) switchBot(deliverable.botId);
    setPendingOpen({
      botId: deliverable.botId,
      taskId: deliverable.taskId,
      kind: deliverable.kind,
      visit: chatVisit.current,
      generation: ++openGeneration.current,
    });
  }
  useEffect(() => {
    if (!pendingOpen) return;
    if (modalOpen || dialogOpen()) {
      cancelPendingOpen();
      return;
    }
    if (!currentOpenTarget(pendingOpen, selectedRef.current, chatVisit.current, openGeneration.current)) {
      setPendingOpen(undefined);
      return;
    }
    if (chat?.bot.botId !== pendingOpen.botId) return;
    if (activePage || (panel && window.innerWidth <= MOBILE_MAX_WIDTH)) {
      cancelPendingOpen();
      return;
    }
    const parts = pendingOpen.kind === 'command' ? ['user', 'assistant'] : ['assistant', 'user'];
    const message = parts.map(part => document.getElementById(`task-message-${pendingOpen.taskId}-${part}`))
      .find(Boolean) ?? document.getElementById(`task-digest-${pendingOpen.taskId}`)
      ?? document.getElementById(`task-receipt-${pendingOpen.taskId}`);
    if (!message) {
      if (chat.hasMore && chatLimit.current < CHAT_PAGE_MAX) {
        // Older than the loaded page: load more of this chat and look again once it arrives.
        chatLimit.current = CHAT_PAGE_MAX;
        const id = pendingOpen.botId;
        const targetVisit = pendingOpen.visit;
        const targetGeneration = pendingOpen.generation;
        const read = beginChatRead(id);
        void api<Chat>(chatPath(id))
          .then(value => { if (acceptChatRead(read)) setChat(value); })
          .catch(e => {
            if (!currentChatRead(read) || read.sequence < chatShown.current) return;
            if (chatVisit.current !== targetVisit || openGeneration.current !== targetGeneration) return;
            setError((e as Error).message);
            setPendingOpen(undefined);
          });
        return;
      }
      // A refresh sent before widening can still land with the first page; wait for the wider one before giving up.
      if (chat.hasMore && chat.messages.length <= CHAT_PAGE) return;
      setError(chat.hasMore ? OLDER_THAN_CHAT : NOT_IN_CHAT);
      setPendingOpen(undefined);
      return;
    }
    if (!isMessageVisible(message)) {
      cancelPendingOpen();
      return;
    }
    // A long result is read from its title; centring it opened the panel mid-text. The reader has left the bottom, and
    // the jump is instant so the first frames of a smooth scroll cannot read as following the latest messages again.
    following.current = false;
    message.scrollIntoView({ behavior: 'instant', block: 'start' });
    message.focus({ preventScroll: true });
    setPendingOpen(undefined);
  }, [chat, pendingOpen, panel, activePage, modalOpen]);
  async function send(event: React.FormEvent) {
    event.preventDefault(); await sendContent(draft, false, replyTo);
  }
  // 重新发送 repeats a message that did not finish with its own files, notes and quote; the composer's draft, chips and
  // choices belong to the next message and stay where they are. One request id per message makes a second click a replay.
  async function resend(task: TaskRecord) {
    if (sending || !current) return;
    setSending(true); setError('');
    following.current = true;
    try {
      await api<TaskRecord>(`/api/bots/${task.botId}/messages`, resendRequest(task));
      void refresh();
    } catch (e) { setError((e as Error).message); } finally { setSending(false); }
  }
  // Only the composer's own send carries the quote; hand-overs repeat their text without it.
  async function sendContent(value: string, stayOnMain = false, quote?: QuoteDraft): Promise<boolean> {
    if (!value.trim() || sending || !current || firstPlaceholder(value) || sourceConflict) return false;
    if (appSource === null) {
      setError('上次选择的应用资料无法恢复，请重新选择或恢复常规权限。');
      return false;
    }
    const id = current.botId; const content = value.trim();
    const visit = contextVisit.current.sequence;
    // A receipt can arrive in B or after A → B → A. Match the original draft, independently of which visit is active.
    const sent = { text: draft, noteIds: selectedNoteIds, appSource };
    const clearAdmittedDraft = () => {
      clearSentDraft(localStorage, id, sent.text, sent.noteIds, sent.appSource);
      if (selectedRef.current !== id || !displayedDraft.current || !sameDraft(sent, displayedDraft.current)) return;
      setAppSource(undefined);
      setDraft('');
      setSelectedNoteIds(undefined);
      if (currentContextVisit(id, visit)) {
        setChooserOpen(false);
        setRevision(undefined);
        if (quote) setReplyTo(undefined);
      }
    };
    // The same text with a different material choice or quote is a different request, so it must not replay the first one.
    const attachmentIds = attachments.map(a => a.id);
    const fingerprint =
      `${id}:${content}:${selectedNoteIds?.join(',') ?? '*'}:${attachmentIds.join(',')}`
      + `:${activePage ? '' : revision?.id ?? ''}:${quote?.id ?? ''}`
      + `:page:${activePage?.deliverable.id ?? ''}:${activePage?.deliverable.version ?? ''}`
      + (quote?.digestItemIndex === undefined ? '' : `:digest:${quote.digestItemIndex}`)
      + (appSource ? `:app:${JSON.stringify(appSource)}` : '');
    const key = `dailybot.pending.${id}`;
    const saved = readPendingSend(localStorage.getItem(key));
    setSending(true); setError('');
    following.current = true;
    // A stored send whose answer was lost is settled first by asking whether it got in, never by sending it again:
    // sending would admit a message the user may have given up on. Its files were used up if it got in, so it cannot
    // be rebuilt from today's chips either.
    const fresh = pendingFresh(saved?.savedAt, Date.now());
    const requestDraft: Omit<ChatRequest, 'requestId'> = {
      content, ...(selectedNoteIds ? { noteIds: selectedNoteIds } : {}), ...(attachmentIds.length ? { attachmentIds } : {}),
      ...(appSource ? { appSource } : {}),
      ...(activePage ? { pageReference: { id: activePage.deliverable.id, version: activePage.deliverable.version } }
        : revision ? { revisionOf: revision.id } : {}),
      ...(quote ? { quoteMessageId: quote.id } : {}),
      ...(quote?.digestItemIndex !== undefined ? { digestItemIndex: quote.digestItemIndex } : {}),
    };
    if (saved?.body && fresh && saved.fingerprint !== fingerprint) {
      try {
        const admitted = await api<TaskRecord>(`/api/bots/${id}/messages/requests/${encodeURIComponent(saved.id)}`);
        if (selectedRef.current === id && activePageRef.current === activePage) {
          trackPageRevision(admitted);
        }
        if (readPendingSend(localStorage.getItem(key))?.id === saved.id) localStorage.removeItem(key);
        messageRequest.current = { fingerprint: '', id: newRequestId() };
        const same = draftAlreadySent(saved.body, requestDraft);
        if (currentContextVisit(id, visit)) {
          invalidateContextReads();
          const consumed = new Set((admitted.libraryContext ?? []).filter(note => note.attachment).map(note => note.id));
          setAttachments(previous => previous.filter(item => !consumed.has(item.id)));
        }
        if (same) clearAdmittedDraft();
        if (currentContextVisit(id, visit)) {
          setError(same ? '这条消息之前已经发出，没有再发一次。' : '上一条消息之前已经发出；输入框里的草稿保留着，请核对后再发送。');
        }
        void refresh();
        setSending(false);
        return same;
      } catch (e) {
        // Not found: it never got in, so the stored request goes and this draft is sent as new. Anything else says
        // nothing about it (offline, device access, the host failing), so it stays and nothing is sent yet.
        if (!(e instanceof ApiError && e.status === 404)) {
          setError((e as Error).message); setSending(false);
          return false;
        }
        const ownsPending = readPendingSend(localStorage.getItem(key))?.id === saved.id;
        if (!currentContextVisit(id, visit) || !ownsPending) {
          setSending(false);
          return false;
        }
        localStorage.removeItem(key);
      }
    }
    if (fresh && saved?.fingerprint === fingerprint) messageRequest.current = { fingerprint, id: saved.id };
    if (messageRequest.current.fingerprint !== fingerprint) messageRequest.current = { fingerprint, id: newRequestId() };
    if ((!saved || !localStorage.getItem(key)) && availabilityRef.current && !availabilityRef.current.canRun) {
      setSending(false);
      openModelSettings({ fromComposerSend: true });
      return false;
    }
    const body: ChatRequest = { ...requestDraft, requestId: messageRequest.current.id };
    localStorage.setItem(key, JSON.stringify({ ...messageRequest.current, body, savedAt: Date.now() }));
    try {
      const result = await api<TaskRecord>(`/api/bots/${id}/messages`, body);
      if (selectedRef.current === id && activePageRef.current === activePage) {
        trackPageRevision(result);
      }
      if (current.isMain && !stayOnMain) {
        localStorage.setItem('dailybot.navigation', JSON.stringify({ taskId: result.taskId, originBotId: id }));
      }
      if (readPendingSend(localStorage.getItem(key))?.id === body.requestId) localStorage.removeItem(key);
      clearAdmittedDraft();
      if (currentContextVisit(id, visit)) {
        invalidateContextReads();
        const consumed = new Set((result.libraryContext ?? []).filter(note => note.attachment).map(note => note.id));
        setAttachments(previous => previous.filter(item => !consumed.has(item.id)));
      }
      messageRequest.current = { fingerprint: '', id: newRequestId() };
      void refresh();
      return true;
    } catch (e) {
      if (isModelAdmissionError(e)) {
        if (readPendingSend(localStorage.getItem(key))?.id === body.requestId) {
          localStorage.removeItem(key);
        }
        if (currentContextVisit(id, visit)) {
          messageRequest.current = { fingerprint: '', id: newRequestId() };
          openModelSettings({
            fromComposerSend: true,
            overrideAvailability: availabilityFromAdmissionError(e),
          });
        }
        void refresh(false);
        return false;
      }
      if (shownSource && e instanceof ApiError && e.status === 409) {
        marketChanged('source');
        if (e.message === APP_SOURCE_CHANGED) {
          if (currentContextVisit(id, visit)) setError(SOURCE_NOT_SENT);
          return false;
        }
      }
      setError((e as Error).message);
      return false;
    } finally { setSending(false); }
  }
  function openTask(id: string) {
    const botId = selectedRef.current;
    if (!botId || groupIdOf(botId)) return;
    if (window.innerWidth <= MOBILE_MAX_WIDTH) setPanel(undefined);
    setPendingOpen({
      botId,
      taskId: id,
      visit: chatVisit.current,
      generation: ++openGeneration.current,
    });
  }
  async function retryReply(id: string) {
    if (retryingTaskId) return;
    const record = chat?.tasks.find(t => t.taskId === id) as PresentedTask | undefined;
    if (!record || !taskOutcome(record).canRetry) return;
    // Reuse the request id so a repeated click retries the same reply instead of creating another.
    const requestId = retryIntents.current.get(id) ?? newRequestId();
    retryIntents.current.set(id, requestId);
    setRetryingTaskId(id);
    setError('');
    try {
      await api<TaskRecord>(`/api/tasks/${id}/retry-reply`, { requestId });
      retryIntents.current.delete(id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRetryingTaskId(undefined);
    }
  }
  function showConnectedToast() {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setConnectToast(MODEL_CONNECTED_TOAST);
    toastTimerRef.current = window.setTimeout(() => {
      setConnectToast('');
      toastTimerRef.current = undefined;
    }, CONNECT_TOAST_MS);
  }

  async function retrySimulation(id: string) {
    if (simulationRetryPending.current.has(id)) return;
    simulationRetryPending.current.add(id);
    setRetryingSimulationId(id);
    const requestId = simulationRetryIntents.current.get(id) ?? newRequestId();
    simulationRetryIntents.current.set(id, requestId);
    try {
      await api<TaskRecord>(`/api/tasks/${encodeURIComponent(id)}/retry-simulation`, { requestId });
      simulationRetryIntents.current.delete(id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      simulationRetryPending.current.delete(id);
      setRetryingSimulationId(undefined);
    }
  }

  function currentSourceKey(): string {
    const selectedId = selectedRef.current;
    if (!selectedId) return 'welcome';
    const page = activePageRef.current?.deliverable;
    const conversation = groupIdOf(selectedId) ? `group:${selectedId}` : `bot:${selectedId}`;
    return page ? `${conversation}:page:${page.id}:v${page.version}` : conversation;
  }

  function handleSkipOnboarding() {
    writeOnboardingSkipped(true);
    setOnboardingSkipped(true);
  }

  function openModelSettings(options: {
    fromComposerSend?: boolean;
    overrideAvailability?: ModelAvailability;
    resendTaskId?: string;
  } = {}) {
    setMobileNav(false);
    if (options.resendTaskId && availabilityRef.current?.canRun && availabilityRef.current.mode === 'live') {
      void retrySimulation(options.resendTaskId);
      return;
    }
    const effective = options.overrideAvailability ?? availabilityRef.current;
    if (effective?.canRun && !options.fromComposerSend) {
      pendingConnectReturnRef.current = undefined;
      setPendingConnectReturn(undefined);
      openSettings('models');
      return;
    }
    if (options.overrideAvailability) {
      setMode(options.overrideAvailability.mode);
      setAvailability(options.overrideAvailability);
    }
    const intent: PendingConnectReturn = {
      sourceKey: currentSourceKey(),
      fromComposerSend: Boolean(options.fromComposerSend),
      openedAtMode: effective?.mode ?? 'unconfigured',
      visitSeq: chatVisit.current,
    };
    pendingConnectReturnRef.current = intent;
    setPendingConnectReturn(intent);
    openSettings('models');
  }

  function acceptModelStatus(status: {
    mode: string;
    modelAvailability?: ModelAvailability;
    lastLiveOutcome?: LiveOutcome;
  }, request: number): boolean {
    if (request < modelStatusShown.current) return false;
    modelStatusShown.current = request;
    const next = availabilityFromMode(status.mode, status.modelAvailability);
    availabilityRef.current = next;
    setMode(status.mode);
    setAvailability(next);
    setLiveOutcome(status.lastLiveOutcome);
    if (next?.mode === 'live' && next.canRun) {
      writeOnboardingSkipped(true);
      setOnboardingSkipped(true);
    }
    return true;
  }

  async function handleModelsChanged(pendingSnapshot: PendingConnectReturn | undefined, connected = false) {
    const statusRequest = ++modelStatusAsked.current;
    const wasLive = availabilityRef.current?.mode === 'live';
    invalidateGlobalReads();
    try {
      const status = await api<{
        modelRequests: number;
        mode: string;
        modelAvailability?: ModelAvailability;
        lastLiveOutcome?: LiveOutcome;
      }>('/api/status');
      if (!acceptModelStatus(status, statusRequest)) return;
      const nextAvailability = availabilityFromMode(status.mode, status.modelAvailability);
      const isReady = Boolean(nextAvailability?.canRun && status.mode === 'live');
      if (isReady && connected) {
        const owned = pendingSnapshot === pendingConnectReturnRef.current && isConnectReturnOwned(pendingSnapshot, {
          currentSourceKey: currentSourceKey(),
          visitSeq: chatVisit.current,
          settingsSection: settingsRef.current,
        });
        if (owned || (!wasLive && !pendingSnapshot && settingsRef.current === 'models')) showConnectedToast();
        if (owned && pendingSnapshot) {
          closeSettings();
          requestAnimationFrame(() => {
            if (chatVisit.current !== pendingSnapshot.visitSeq || currentSourceKey() !== pendingSnapshot.sourceKey
              || settingsRef.current || dialogOpen()) return;
            if (groupIdOf(selectedRef.current)) setGroupReturnFocusTick(tick => tick + 1);
            else if (window.matchMedia('(pointer: coarse)').matches) conversationBox.current?.focus({ preventScroll: true });
            else composerInput.current?.focus();
          });
        }
      }
      void refresh();
    } catch {
      void refresh(false);
    }
  }
  async function decideCommand(id: string, decision: CommandDecision) {
    await api(`/api/computer/commands/${encodeURIComponent(id)}/decision`, { decision });
    await refresh();
  }
  async function stopCommand(id: string) {
    await api(`/api/computer/commands/${encodeURIComponent(id)}/stop`, {});
    await refresh();
  }
  // A refusal is shown on the card itself, which keeps an edit in progress (R4-09); the card is re-read either
  // way, since a refusal often means it changed elsewhere.
  async function handleConfirmProposal(proposalId: string, editedText?: string) {
    try {
      await api(`/api/proposals/${encodeURIComponent(proposalId)}/confirm`, {
        requestId: newRequestId(),
        ...(editedText === undefined ? {} : { editedText }),
      });
    } finally {
      await refresh();
    }
  }
  async function handleDismissProposal(proposalId: string) {
    try {
      await api(`/api/proposals/${encodeURIComponent(proposalId)}/dismiss`, {});
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function onGoalSaved(goal: Goal) {
    invalidateGlobalReads();
    setGoals(previous => {
      const known = previous.find(item => item.goalId === goal.goalId);
      if (known && known.revision > goal.revision) return previous;
      return known ? previous.map(item => item.goalId === goal.goalId ? goal : item) : [...previous, goal];
    });
  }
  function onCreated(bot: BotDefinition) {
    invalidateGlobalReads();
    setBots(previous => previous.some(item => item.botId === bot.botId) ? previous : [...previous, bot]);
    setCreating(false);
    switchBot(bot.botId);
    void refresh();
  }
  function onUpdated(bot: BotDefinition) { setEditing(false); switchBot(bot.botId); void refresh(); }
  // The rail menu and 编辑助手 share these actions: archive asks first, and an open chat that leaves the rail gives way
  // to the main assistant. A failure is told where the reader is: in the archive dialog, in 编辑助手 when it asked
  // (its backdrop covers the banner), or above the composer.
  function botAction(bot: BotDefinition, action: Exclude<RailAction, 'copy-link'>, report?: (message: string) => void) {
    if (action === 'archive') {
      setArchiveError('');
      setArchiving(bot);
      return;
    }
    void runBotAction(bot, action, report ?? (message => {
      setError(message);
      // The phone drawer would cover the error.
      setMobileNav(false);
    }));
  }
  useEffect(() => {
    if (!archivedFocus || editing || archiving) return;
    setArchivedFocus(undefined);
    if (
      selectedRef.current !== archivedFocus.botId
      || chatVisit.current !== archivedFocus.visit
      || panel
      || mobileNav
      || activePage
      || modalOpen
      || dialogOpen()
    ) return;
    if (window.matchMedia('(pointer: coarse)').matches) conversationBox.current?.focus({ preventScroll: true });
  }, [archivedFocus, editing, archiving, panel, mobileNav, selected, activePage, modalOpen]);
  async function confirmArchive(bot: BotDefinition) {
    setArchiveBusy(true);
    const done = await runBotAction(bot, 'archive', setArchiveError);
    setArchiveBusy(false);
    if (done) setArchiving(undefined);
  }
  async function runBotAction(
    bot: BotDefinition,
    action: Exclude<RailAction, 'copy-link'>,
    report: (message: string) => void,
  ): Promise<boolean> {
    setError('');
    try {
      const path = `/api/bots/${encodeURIComponent(bot.botId)}`;
      const patch = {
        pin: { pinned: true }, unpin: { pinned: false }, hide: { hidden: true }, show: { hidden: false },
      } as const;
      const updated = action === 'archive' || action === 'restore'
        ? await api<BotDefinition>(`${path}/${action}`, {})
        : await api<BotDefinition>(path, { expectedProfileVersion: bot.profileVersion, patch: patch[action] }, 'PATCH');
      const leaves = !showAll && (updated.hidden || updated.status !== 'active');
      const main = bots.find(candidate => candidate.isMain);
      if (leaves && selectedRef.current === bot.botId && main) {
        closePanel();
        switchBot(main.botId);
        setArchivedFocus({ botId: main.botId, visit: chatVisit.current });
      }
      setEditing(false);
      await refresh();
      return true;
    } catch (e) {
      report((e as Error).message);
      return false;
    }
  }
  // The + menu's tools go away with this Escape; the keyboard goes back to the + that opened them.
  usePageEscape(() => {
    if (activePage) {
      closePage();
      return;
    }
    setMobileNav(false);
    closePanel();
    setDelegationOpen(false);
    setStartersOpen(false);
    setChooserOpen(false);
  }, { from: [startersBox, delegationBox], to: composerPlus });
  useEffect(() => {
    // Design.md 快捷键; the Mac client's menu replays the same key presses (src/contracts/shortcuts.ts).
    const mac = onMac();
    const onShortcut = (event: KeyboardEvent) => {
      const action = shortcutFor(event, mac);
      // An open dialog or menu keeps the keyboard; the page behind a dialog is inert.
      if (!action || dialogOpen() || document.querySelector('[role="menu"]:not([hidden])')) return;
      // Without a chat on screen there is nothing to search; leave the browser's own find alone.
      if (action === 'find-in-chat' && (!messagesBox.current?.isConnected || messagesBox.current.hidden)) return;
      event.preventDefault();
      const phone = window.innerWidth <= MOBILE_MAX_WIDTH;
      if (action === 'find-in-chat') {
        // The find bar handles Escape itself.
        setFinding(true);
      } else if (action === 'toggle-sidebar') {
        if (phone) setMobileNav(open => !open);
        else setRailExpanded(!railExpandedNow.current);
      } else if (action === 'search-assistants') {
        // The search shows where names do: the expanded rail, or the phone drawer.
        if (phone) setMobileNav(true);
        else setRailExpanded(true);
        requestAnimationFrame(() => railSearch.current?.focus());
      } else if (action === 'new-assistant') {
        setMobileNav(false);
        setCreating(true);
      } else {
        setMobileNav(false);
        openSettings('general');
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [setRailExpanded]);
  useEffect(() => {
    const follow = () => {
      // A clicked system notification opens its chat; the hash is cleared so the next click changes it again.
      const opened = botFromOpenHash(location.hash);
      if (!opened) {
        const next = settingsSectionFromHash(location.hash);
        if (next !== 'connections') setMarketEntry(undefined);
        settingsRef.current = next;
        if (next !== 'models') {
          pendingConnectReturnRef.current = undefined;
          setPendingConnectReturn(undefined);
        }
        setSettings(next);
        return;
      }
      history.replaceState(null, '', location.pathname + location.search);
      pendingConnectReturnRef.current = undefined;
      settingsRef.current = undefined;
      setSettings(undefined);
      switchBot(opened);
      // The click on the notification is the reader seeing it; the client window may not report focus yet.
      notificationOpenedBot.current = opened;
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  const selectedUnseen = unseen[selected] ?? 0;
  useEffect(() => {
    setReturnSummary(undefined);
    returnSummaryBot.current = undefined;
    returnSummaryRequest.current += 1;
    return () => { returnSummaryRequest.current += 1; };
  }, [selected]);
  useEffect(() => {
    if (!selected || selectedUnseen === 0) return;
    const request = ++returnSummaryRequest.current;
    returnSummaryBot.current = undefined;
    const botId = selected;
    // The visit keeps its captured target after the read badge clears.
    void api<{ items: InboxItem[] }>('/api/inbox').then(({ items }) => {
      if (returnSummaryRequest.current !== request) return;
      returnSummaryBot.current = botId;
      const latest = items.find(item => item.botId === botId && item.unread);
      setReturnSummary(latest
        ? { status: 'available', count: selectedUnseen, taskId: latest.taskId }
        : { status: 'unavailable', count: selectedUnseen });
    }).catch(() => {
      if (returnSummaryRequest.current === request) {
        returnSummaryBot.current = botId;
        setReturnSummary({ status: 'unavailable', count: selectedUnseen });
      }
    });
  }, [selected, selectedUnseen]);

  useEffect(() => {
    if (!selected || selectedUnseen === 0 || !returnSummary || returnSummaryBot.current !== selected) return;
    // Capture this visit’s unread target before clearing notifications; later inbox reads cannot recover it.
    // Only a reader looking at this chat has seen its results; a hidden or background window must not swallow them.
    // The Mac client's web view can report no focus while it is in front, so touching the page also counts.
    const markSeen = () => {
      if (notificationOpenedBot.current === selected || (document.visibilityState === 'visible' && document.hasFocus())) {
        notificationOpenedBot.current = undefined;
        markBotSeen(selected);
      }
    };
    const touched = () => markBotSeen(selected);
    markSeen();
    window.addEventListener('focus', markSeen);
    document.addEventListener('visibilitychange', markSeen);
    window.addEventListener('pointerdown', touched);
    window.addEventListener('keydown', touched);
    return () => {
      window.removeEventListener('focus', markSeen);
      document.removeEventListener('visibilitychange', markSeen);
      window.removeEventListener('pointerdown', touched);
      window.removeEventListener('keydown', touched);
    };
  }, [selected, selectedUnseen, returnSummary]);
  function openSettings(section: SettingsSectionId) {
    if (section !== 'models') {
      pendingConnectReturnRef.current = undefined;
      setPendingConnectReturn(undefined);
    }
    location.hash = settingsHash(section);
  }
  function openMarket(appId?: string, options: {
    cleaned?: string; link?: WorkLink; domain?: ServiceDomain; task?: WorkTask; repair?: AppSource;
  } = {}) {
    setMarketEntry({ appId, botId: selected, original: draft, ...options });
    openSettings('connections');
  }
  function repairSource(source: AppSource, service?: string) {
    if (error === SOURCE_NOT_SENT) setError('');
    const link = !service && source.connectorId === 'feishu' ? workLink(draft) : undefined;
    const domain = service === 'Lark' ? 'larksuite.com' : service === '飞书' ? 'feishu.cn'
      : link?.resource === source.resource ? link.domain : undefined;
    openMarket(source.connectorId, { repair: source, domain });
  }
  const sources = useComposerSources({
    botId: current?.status === 'active' && !sending && !settings && !inherited ? current.botId : undefined,
    input: composerInput, draft, source: appSource,
    onMarket: (id, cleaned, domain) => openMarket(id, { cleaned, domain }),
    onChoose(source, text, caret) {
      applyDraft(withMaterial(text), selectedNoteIds, source);
      setDelegationOpen(false);
      requestAnimationFrame(() => {
        if (selectedRef.current !== selected || settingsRef.current) return;
        composerInput.current?.focus();
        composerInput.current?.setSelectionRange(caret, caret);
      });
    },
  });
  const target = marketEntry?.botId === selected && marketEntry.original === draft ? marketEntry : undefined;
  const marketDraft = target?.cleaned ?? draft;
  const draftLink = useMemo(() => appSource === undefined && !revision && !activePage && draft.includes('https://')
    ? workLink(draft) : undefined, [draft, appSource, revision, activePage]);
  const materialLink = draftLink ?? (appSource === undefined && !revision && !activePage ? articleLink(draft) : undefined);
  const materialButton = current?.status === 'active' && materialLink && (
    <MaterialButton key={current.botId + ':' + materialLink.url + ':' + webEnabled} botId={current.botId}
      disabled={sending || importing || attachments.length + (selectedNoteIds?.length ?? 0) >= LIBRARY_CONTEXT_NOTES}
      draft={draft} link={materialLink} web={webEnabled} onAttach={addLibraryFile}/>
  );
  const connect = useMemo(() => appSource === undefined && !revision && !activePage ? connectRequest(draft) : undefined,
    [draft, appSource, revision, activePage]);
  const closeSettings = useCallback(() => {
    pendingConnectReturnRef.current = undefined;
    settingsRef.current = undefined;
    setPendingConnectReturn(undefined);
    history.replaceState(null, '', location.pathname + location.search);
    setMarketEntry(undefined);
    setSettings(undefined);
  }, []);
  const settingsHooks: SettingsHooks = {
    marketFromChat: Boolean(marketEntry),
    marketApp: target?.appId,
    marketAssistant: current?.status === 'active' && !sending ? {
      botId: current.botId,
      name: current.name,
      hasDraft: Boolean(marketDraft.trim()),
      repair: target?.repair,
      link: target?.link,
      requestedDomain: target?.domain,
      task: target?.task,
      onPrepare(prompt, source, mode) {
        if (selectedRef.current !== current.botId || settingsRef.current !== 'connections') return;
        closeSettings();
        if (window.innerWidth <= MOBILE_MAX_WIDTH) setPanel(undefined);
        // Attaching an app keeps an existing request verbatim. Skills add instructions after the draft.
        if (source && mode === 'append') insertDraft(taskDraft(marketDraft, prompt), source);
        else if (source) insertDraft(marketDraft.trim() ? withMaterial(marketDraft) : prompt, source);
        else addDraft(prompt);
      },
    } : undefined,
    theme,
    onTheme: next => {
      setTheme(next);
      return saveTheme(next);
    },
    appearance,
    onAppearance: next => {
      setAppearance(next);
      return saveAppearance(next);
    },
    onPreview: setPreviewPalette,
    showAll,
    onToggleShowAll: () => setShowAll(!showAll),
    onModelsChanged: connected => { void handleModelsChanged(pendingConnectReturn, connected); },
    modelAvailability: availability,
    modelReturnNotice: pendingConnectReturn?.fromComposerSend ? RETURN_TO_SEND_NOTICE : undefined,
  };
  const delegationBots = current ? eligibleDelegationBots(current, bots) : [];
  const currentPending = pending.filter(item => item.botId === selected && !item.groupId);
  const inConversation = Boolean(selectedGroup) || Boolean(chat?.bot.botId === selected && chat.messages.length);
  function clearErrorBanner() {
    const focused = document.activeElement;
    const pane = focused instanceof HTMLElement && focused.closest('.error-banner')
      ? focused.closest<HTMLElement>('.side-panel') : null;
    setError('');
    pane?.focus({ preventScroll: true });
  }
  const errorBanner = error ? (
    <ErrorBanner
      message={error}
      onReconnect={() => {
        clearErrorBanner();
        void refresh();
      }}
      onDismiss={clearErrorBanner}
    />
  ) : undefined;
  const activeGroupFocus = !modalOpen
    && !activePage
    && currentOpenTarget(groupFocus, selected, chatVisit.current, openGeneration.current)
    && (!panel || window.innerWidth > MOBILE_MAX_WIDTH)
    ? groupFocus
    : undefined;
  return <div className="app-shell">
    {document.documentElement.dataset.shell === 'desktop' && <div className="titlebar-drag" aria-hidden="true"/>}
    {connectToast && (
      <div className="connect-toast" role="status" aria-live="polite">
        {connectToast}
      </div>
    )}
    <a className="skip-link" href="#chat-composer">跳到消息输入</a>
    <Sidebar
      theme={theme}
      onTheme={settingsHooks.onTheme}
      bots={bots}
      activity={activity}
      unseen={unseen}
      selected={selected}
      open={mobileNav}
      showAll={showAll}
      status={modelStatus(mode, new Date(), liveOutcome, availability)}
      onSelect={switchBot}
      onCreate={() => { setMobileNav(false); setCreating(true); }}
      groups={groups}
      onCreateGroup={() => { setMobileNav(false); setCreatingGroup(true); }}
      onOpenSettings={section => {
        setMobileNav(false);
        if (section === 'models') {
          openModelSettings({});
          return;
        }
        if (section === 'connections') openMarket();
        else openSettings(section);
      }}
      resultsOpen={panel === 'results'}
      unreadResults={unseenTotal}
      onOpenResults={() => { setMobileNav(false); togglePanel('results'); }}
      pendingPanelOpen={panel === 'pending'}
      pendingCount={pending.length}
      pendingItems={pending}
      onOpenPending={() => { setMobileNav(false); togglePanel('pending'); }}
      goalsOpen={panel === 'goals'}
      onPrepareGoals={prepareGoals}
      onOpenGoals={() => { setMobileNav(false); togglePanel('goals'); void refreshActivity(); }}
      onBotAction={botAction}
      expanded={railExpanded}
      onToggleExpanded={() => setRailExpanded(!railExpanded)}
      onCloseNav={() => setMobileNav(false)}
      searchRef={railSearch}
      mac={onMac()}
    />
    <main className={`workspace${panel ? ' has-panel' : ''}${inConversation ? ' in-conversation' : ''}`}>
    <Header
      bot={current}
      group={selectedGroup}
      section={panel}
      activity={current ? activity[current.botId] : undefined}
      onOpenAssistant={() => togglePanel('assistant')}
      onOpenGroup={() => togglePanel('group')}
      onMenu={() => setMobileNav(!mobileNav)}
    />
    <div className="workspace-content">{selectedGroup ? (
      <GroupConversation
        key={selectedGroup.group.groupId}
        listing={selectedGroup}
        tick={groupTick}
        pageDetail={activePage}
        onOpenPage={openChatPage}
        onReviewPage={reviewPage}
        onPageUpdated={updateOpenPage}
        onPageRevisionAdmitted={trackPageRevision}
        onClosePage={closePage}
        onExportPage={exportPage}
        computerLocal={computerLocal}
        onDecideCommand={decideCommand}
        onStopCommand={stopCommand}
        focus={activeGroupFocus}
        onFocused={clearGroupFocus}
        onChanged={() => void refreshActivity()}
        onError={showGroupError}
        availability={availability}
        onRequireModel={overrideAvailability => openModelSettings({ fromComposerSend: true, overrideAvailability })}
        returnFocusTick={groupReturnFocusTick}
        strip={(<>
          <SimulationStrip
            mode={mode}
            availability={availability}
            cardOffersConnect={false}
            onConnect={() => openModelSettings({})}
          />
          <ModelStatusNote status={modelStatus(mode, new Date(), liveOutcome, availability)}/>
        </>)}
        banner={!panel ? errorBanner : undefined}
      />
    ) : <section
      className={`conversation${activePage ? ' page-open' : ''}`}
      ref={conversationBox}
      style={{ '--page-dock-clearance': `${dockClearance}px` } as React.CSSProperties}
      tabIndex={-1}
      data-focus-fallback="touch"
      aria-label="独立 Bot 聊天"
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => {
        const file = event.dataTransfer.files[0];
        if (!file) return;
        event.preventDefault();
        void addLibraryFile(file);
      }}
    >
      {finding && <ChatFind key={selected} container={messagesBox} onClose={() => setFinding(false)} />}
      <div
        className="messages"
        hidden={Boolean(activePage)}
        inert={Boolean(activePage)}
        aria-live="polite"
        aria-busy={loadingEarlier || undefined}
        ref={messagesBox}
        tabIndex={-1}
        onScroll={onMessagesScroll}
      >
        {showingChat && <ConversationUpdates
          key={`updates:${selected}`}
          botId={selected}
          summary={returnSummary}
          pending={currentPending}
          onOpen={openResult}
        />}
        {showingChat && (
          <ChatMessages
            key={`messages:${selected}`}
            onNewTask={() => composerInput.current?.focus()}
            onSteered={refresh}
            onContinueFinished={current.status === 'active' && !sending && !importing && !contextLoading
              && !draft && !replyTo && !revision && !activePage && !attachments.length
              && !selectedNoteIds && appSource === undefined ? continueFinished : undefined}
            onShowEarlier={showEarlier}
            bot={current}
            bots={bots}
            chat={chat}
            activity={chat.delegatedTasks?.some(item => item.status === 'running') ? activity : undefined}
            taskSteps={taskSteps}
            deltas={deltas}
            retryingTaskId={retryingTaskId}
            onDraft={insertDraft}
            onAddDraft={addDraft}
            onStarter={startTask}
            onOpenBot={switchBot}
            onOpenRoutines={() => openPanel('assistant')}
            onRetry={id => void retryReply(id)}
            onResend={task => void resend(task)}
            onRecall={current.status === 'active' ? setRecalling : undefined}
            onReact={current.status === 'active' ? (id, emoji) => void reactToMessage(id, emoji) : undefined}
            onReply={current.status === 'active' ? replyToMessage : undefined}
            onOpenModels={resendTaskId => openModelSettings({ resendTaskId })}
            retryingSimulationId={retryingSimulationId}
            mode={mode}
            availability={availability}
            onboardingSkipped={onboardingSkipped}
            onSkipOnboarding={handleSkipOnboarding}
            onOpenMarket={current.status === 'active' && !sending ? openMarket : undefined}
            onRepairSource={current.status === 'active' && !sending ? repairSource : undefined}
            hasDraft={hasMaterial || (!!draft.trim() && !isStarterDraft(draft))}
            deliverables={botDeliverables}
            onOpenPage={openChatPage}
            onSaveResult={current.status === 'active' ? saveResult : undefined}
            onRevise={current.status === 'active' ? reviseFrom : undefined}
            savedResults={savedResults}
            onSaveToLibrary={current.status === 'active' ? task => void saveToLibrary(task) : undefined}
            onConfirmProposal={handleConfirmProposal}
            onDismissProposal={handleDismissProposal}
            onQuestionSettled={refresh}
            computerLocal={computerLocal}
            onDecideCommand={decideCommand}
            onStopCommand={stopCommand}
            cancellingTaskId={cancellingTaskId}
            onCancelTask={id => void cancelTask(id)}
          />
        )}
        {!chat && <p className="muted loading">正在加载聊天…</p>}
      </div>
      {activePage && <PageStage detail={activePage} onClose={closePage} onExport={exportPage} onReview={reviewPage} />}
      <div className={`composer-area${activePage ? ' page-dock' : ''}`} ref={composerArea}>
        {activePage && chat?.bot.botId === selected && <PageCompanion
          page={activePage.deliverable} author={chat.bot.name}
          feedback={pageCompanionFeedback(
            activePage.deliverable, selected, chat.tasks, chat.messages, chat.pages ?? [], chat.delegatedTasks,
          )}
        />}
        {showJump && !activePage && (
          <button className="jump-latest" onClick={scrollToLatest}>
            <span aria-hidden="true">↓</span> 回到最新消息
          </button>
        )}
        <input
          ref={libraryInput}
          className="library-file-input"
          type="file"
          accept={ACCEPTED_FILES}
          aria-label="选择要添加的资料文件"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void addLibraryFile(file);
          }}
        />
        {importing && <p className="composer-hint" role="status">正在添加资料…</p>}
        {unfilled && <p className="composer-hint" role="status">先把【】里的内容换成你的材料，再发送</p>}
        {connect && current?.status === 'active' && !sources.visible && (
          <div className="work-link-hint" role="group" aria-label="应用连接建议">
            <span className="app-mark" data-app={connect.id} aria-hidden="true"/>
            <span role="status">{connect.name} · 可直接设置连接</span>
            <button type="button" disabled={sending} onClick={() => openMarket(connect.id, { cleaned: '', domain: connect.domain })}>
              打开设置
            </button>
          </div>
        )}
        {draftLink && current?.status === 'active' ? (
          <WorkLinkHint
            key={current.botId}
            botId={current.botId}
            link={draftLink}
            disabled={sending}
            onChoose={source => { setDelegationOpen(false); insertDraft(draft, source); }}
            onMarket={() => openMarket(draftLink.connectorId, { link: draftLink })}
          >{materialButton}</WorkLinkHint>
        ) : materialLink?.kind === 'article' && materialButton ? (
          <div className="work-link-hint" role="group" aria-label="草稿中的工作链接">
            <span className="app-mark" data-app={materialLink.connectorId} aria-hidden="true"/>
            <span role="status">{{ wecom: '企业微信 · 官方公告', feishu: '飞书 · 使用帮助',
              gitee: 'Gitee · Markdown 文件' }[materialLink.connectorId]}</span>
            {materialButton}
          </div>
        ) : shownSource === undefined && linkNeedsWeb(draft, webEnabled) && (
          <p className="composer-hint" role="status">
            这个助手还不能读取网页，消息里的链接不会被打开。
            <button type="button" onClick={() => openPanel('assistant')}>去开启</button>
          </p>
        )}
        {revision && (
          <p className="revision-chip" role="status">
            继续修改成果《{revision.title}》第 {revision.version} 版：回复会成为第 {revision.version + 1} 版
            <button type="button" onClick={() => setRevision(undefined)}>取消</button>
          </p>
        )}
        <AttachmentChips attachments={attachments} busy={importing || sending} onKeep={keepAttachment} onDiscard={discardAttachment} />
        {current && prior?.appSource && (sourceConflict || shownSource === undefined) && (
          <PriorAppSource
            source={prior.appSource} receipt={prior.appSourceReceipt} conflict={sourceConflict} disabled={sending}
            onChoose={() => { setDelegationOpen(false); insertDraft(withMaterial(draft), prior.appSource); }}
          />
        )}
        {current && shownSource !== undefined && !sourceConflict && (
          <AppSourceChip
            key={JSON.stringify([selected, shownSource])}
            botId={selected}
            source={shownSource}
            locked={!!inherited}
            onRepair={current.status === 'active' ? repairSource : undefined}
            disabled={sending}
            scheduleLabel={issueWatch ? '跟进状态' : undefined}
            onSchedule={appSource && draft.trim() && draft.length <= PLAN_PROMPT_MAX && !unfilled
              && !attachments.length && !selectedNoteIds && !activePage && !replyTo && !revision && !routineDraft
              ? () => {
                openPanel('assistant');
                const line = draft.trim().split(/\r?\n/u, 1)[0]!;
                const name = [...line].length > 22 ? [...line].slice(0, 21).join('') + '…' : line;
                setRoutineDraft({
                  name: issueWatch ? `跟进 Issue #${issueWatch.number}`.slice(0, PLAN_NAME_MAX) : name,
                  prompt: draft, fromComposer: current.botId, appSource, issueWatch,
                });
              } : undefined}
            onChoose={sources.open}
            onClear={() => applyDraft(draft, selectedNoteIds, undefined)}
          />
        )}
        <LibraryContextLine
          notes={contextNotesForNextMessage}
          loading={contextLoading}
          total={library.length}
          attachments={attachments.length}
          chooserOpen={chooserOpen}
          onAdjust={() => setChooserOpen(!chooserOpen)}
        />
        {chooserOpen && (
          <LibraryChooser
            notes={library}
            selected={contextNotesForNextMessage.map(note => note.id)}
            limit={LIBRARY_CONTEXT_NOTES - attachments.length}
            onChange={noteIds => updateDraft(noteIds?.length ? withMaterial(draft) : draft, noteIds)}
            onClose={() => setChooserOpen(false)}
          />
        )}
        {startersOpen && current?.status === 'active' && (
          <div ref={startersBox} className="starter-chips" aria-label="常用任务">
            {startersFor(current).map((starter, index) => (
              // Opened from the + menu: the keyboard starts on the first task rather than back on the + button.
              <button key={starter.label} autoFocus={index === 0} onClick={() => { startTask(starter.draft); setStartersOpen(false); }}>
                <Icon name={starter.icon}/>{starter.label}
              </button>
            ))}
          </div>
        )}
        {delegationOpen && shownSource === undefined && current?.isMain && current.status === 'active' && (
          <DelegationPicker
            ref={delegationBox}
            bots={delegationBots}
            draft={draft}
            busy={sending}
            onSend={content => sendContent(content, true)}
            onClose={() => {
              setDelegationOpen(false);
              // The form goes away; the keyboard goes back to the + that opened it.
              composerPlus.current?.focus();
            }}
          />
        )}
        {!panel && errorBanner}
        {current?.status !== 'active' && current ? (
          <div className="archived-notice">
            此 Bot 已归档，聊天记录仍保留。<button onClick={() => setEditing(true)}>恢复 Bot</button>
          </div>
        ) : <div className="composer-shell">
          {sources.menu}
          {replyTo && (
            <ComposerQuote
              author={replyTo.role === 'user' ? '你' : current?.name ?? '助手'}
              content={replyTo.content}
              onCancel={() => setReplyTo(undefined)}
            />
          )}
          <form className="composer" onSubmit={send}>
            <ComposerMenu
              plusRef={composerPlus}
              isMain={Boolean(current?.isMain && shownSource === undefined)}
              open={plusOpen}
              disabled={sending || importing || !current}
              onToggle={() => { sources.dismiss(); setPlusOpen(!plusOpen); }}
              onClose={closePlus}
              onAddFile={() => libraryInput.current?.click()}
              onSources={inherited ? undefined : () => {
                setStartersOpen(false);
                setDelegationOpen(false);
                sources.open(composerPlus.current);
              }}
              onStarters={() => { setStartersOpen(true); setDelegationOpen(false); }}
              onDelegate={() => { setDelegationOpen(true); setStartersOpen(false); }}
            />
          <textarea
            ref={composerInput}
            id="chat-composer"
            data-focus-fallback="pointer"
            aria-label="交代任务"
            placeholder={shownSource ? '对这份资料有什么要求？' : current ? `给${current.name}交代一件事…` : '交代一件事…'}
            {...sources.aria}
            value={draft}
            maxLength={MESSAGE_MAX}
            onChange={e => {
              updateDraft(e.target.value);
              sources.edit(e.currentTarget, e.nativeEvent);
            }}
            onClick={sources.dismiss}
            disabled={sending || !current}
            onKeyDown={e => {
              if (sources.key(e)) return;
              // Enter while an input method is composing confirms the candidate, it must not send.
              if (e.key === 'Enter' && !e.shiftKey && !composing(e.nativeEvent)) {
                e.preventDefault();
                if (!sources.visible) void send(e);
              }
            }}
          />
          <div className="composer-bottom">
            <button type="submit" aria-label="发送消息"
              disabled={sending || sources.visible || appSource === null || sourceConflict || !draft.trim() || !current || unfilled}>
              {sending ? <span className="send-loading">…</span> : <Icon name="arrow"/>}
            </button>
          </div>
          </form>
          <SimulationStrip
            mode={mode}
            availability={availability}
            cardOffersConnect={false}
            onConnect={() => openModelSettings({})}
          />
          <ModelStatusNote status={modelStatus(mode, new Date(), liveOutcome, availability)}/>
        </div>}
      </div>
    </section>}
    {panel && (
      <SidePanel
        section={panel}
        onClose={closePanel}
        notice={errorBanner}
        actions={panel === 'assistant' && current && !separateDraft ? (
          <button className="panel-round" aria-label="编辑助手" disabled={current.status !== 'active'} onClick={() => setEditing(true)}>
            <Icon name="pen"/>
          </button>
        ) : panel === 'group' && selectedGroup ? (
          <button
            className="panel-round"
            aria-label="编辑群聊"
            disabled={selectedGroup.group.status !== 'active'}
            onClick={() => setEditingGroup(true)}
          >
            <Icon name="pen"/>
          </button>
        ) : undefined}
      >
        {panel === 'group' ? (selectedGroup ? (
          <GroupDetails
            key={selectedGroup.group.groupId}
            view={selectedGroup}
            bots={bots}
            runs={groupRuns}
            busy={Boolean(selectedGroup.busy)}
            onChange={memberBotIds => void changeGroup(() => api(`/api/groups/${selectedGroup.group.groupId}`, {
              expectedRevision: selectedGroup.group.revision, memberBotIds,
            }, 'PATCH'))}
            onArchive={() => void changeGroup(() => api(`/api/groups/${selectedGroup.group.groupId}/archive`, {}))}
            onOpenTask={openGroupTask}
          />
        ) : null) : panel === 'goals' ? (
          <GoalsPanel
            goals={goals}
            bots={bots}
            busy={goalBusy}
            onAct={async (goal, action) => {
              setGoalBusy(true);
              try {
                const saved = await api<Goal>(`/api/goals/${goal.goalId}/actions`, { action, expectedRevision: goal.revision });
                onGoalSaved(saved);
              } finally {
                setGoalBusy(false);
                void refreshActivity();
              }
            }}
            onOpenChat={botId => { cancelPendingOpen(); setPanel(undefined); switchBot(botId); }}
            onDraftPlan={scheduleGoal}
            loadPlans={loadGoalPlans}
            loadProgress={loadGoalProgress}
            onOpenRun={(botId, taskId) => openResult({ botId, taskId })}
            onOpenPage={openDeliveryPage}
            returnToGoal={pageReturn && 'goalId' in pageReturn ? pageReturn : undefined}
            onLink={async (goal, routineId, linked) => {
              setGoalBusy(true);
              try {
                const saved = await api<Goal>(`/api/goals/${goal.goalId}/routines`, {
                  routineId, linked, expectedRevision: goal.revision,
                });
                onGoalSaved(saved);
              } finally {
                setGoalBusy(false);
                void refreshActivity();
              }
            }}
          />
        ) : panel === 'pending' ? (
          <PendingPanel items={pending} bots={bots} groups={groups} onOpen={openResult} />
        ) : panel === 'results' ? (reviewResult ? (
          <ResultHistory
            result={reviewResult}
            onBack={() => { setReviewResult(undefined); setPageReturn(undefined); }}
            onOpenPeriod={openDeliveryPage}
            restorePrevious={pageReturn && 'result' in pageReturn ? pageReturn.compareWith : undefined}
            onOpen={openPage}
            onChanged={() => {
              const latest = resultControls.current;
              if (latest.panel === 'results') void loadResults(latest.query, latest.filters);
              void refresh();
            }}
            onSchedule={scheduleFrom}
          />
        ) : <>
          <InboxPanel
            items={inbox.snapshot?.items ?? []}
            upcoming={inbox.snapshot?.upcoming ?? []}
            readState={{ status: inbox.status, hasSnapshot: inbox.snapshot !== undefined, error: inbox.error }}
            bots={bots}
            onOpen={openResult}
          />
          <ResultsPanel
            deliverables={currentResults.deliverables ?? []}
            readState={{
              status: currentResults.status,
              hasSnapshot: currentResults.deliverables !== undefined,
              error: currentResults.error,
            }}
            query={resultsQuery}
            onQuery={searchResults}
            onOpen={openPage}
            onReview={setReviewResult}
            bots={bots}
            filters={resultsFilter}
            onFilter={filterResults}
            onRefresh={() => {
              void loadResults(resultsQuery);
              void loadInbox();
            }}
          />
          </>) : detailsBot ? (
          <BotDetails
            key={`${detailsBot.botId}:${pendingIssue?.id ?? ''}:${routineDraft?.fromComposer ? 'app-draft' :
              routineDraft?.source?.taskId ?? routineDraft?.goal?.goalId ?? ''}`}
            bot={detailsBot}
            goals={goals}
            onRefreshGoals={() => void refreshActivity()}
            tasks={chat?.bot.botId === detailsBot.botId ? chat.tasks : []}
            routineDraft={routineDraft}
            pendingIssue={pendingIssue?.botId === detailsBot.botId ? pendingIssue : undefined}
            onRepairSource={current?.botId === detailsBot.botId && !sending ? repairSource : undefined}
            draftNavigation={separateDraft ? {
              back: returnFromPlan,
              showPlans: () => { switchBot(detailsBot.botId); openPanel('assistant'); },
            } : undefined}
            onOpenTask={openTask}
            onCancelTask={id => void cancelTask(id)}
            onRetryTask={id => void retryReply(id)}
            retryingTaskId={retryingTaskId}
          />
        ) : routineDraft ? <p role="alert">负责助手已不可用，请先恢复助手。</p> : null}
      </SidePanel>
    )}
    </div>
    </main>
    {creating && (
      <BotCreate onClose={() => setCreating(false)} onCreated={onCreated}/>
    )}
    {creatingGroup && (
      <GroupDialog
        bots={bots}
        onClose={() => setCreatingGroup(false)}
        onDone={group => { setCreatingGroup(false); void refreshActivity().then(() => switchBot(`${GROUP_PREFIX}${group.groupId}`)); }}
      />
    )}
    {editingGroup && selectedGroup && (
      <GroupDialog
        bots={bots}
        group={selectedGroup.group}
        onClose={() => setEditingGroup(false)}
        onDone={() => { setEditingGroup(false); void changeGroup(async () => undefined); }}
      />
    )}
    {editing && current && (
      <BotProfile
        key={`${current.botId}:${current.profileVersion}`}
        bot={current}
        onClose={() => setEditing(false)}
        onUpdated={onUpdated}
        onAction={botAction}
      />
    )}
    {archiving && (
      <ArchiveBotDialog
        name={archiving.name}
        busy={archiveBusy}
        error={archiveError}
        onConfirm={() => void confirmArchive(archiving)}
        onCancel={() => setArchiving(undefined)}
      />
    )}
    {recalling && <RecallDialog busy={recallBusy} onConfirm={() => void recallMessage()} onCancel={cancelRecall}/>}
    {settings && (
      <SettingsContext.Provider value={settingsHooks}>
        <SettingsEntry section={settings} onSection={openSettings} onClose={closeSettings}/>
      </SettingsContext.Provider>
    )}
  </div>;
}
