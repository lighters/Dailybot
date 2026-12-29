import { type AnyConnectorPlugin, resourceFits } from '../connectors/framework/contract.js';
import { CONNECTOR_PLUGINS } from '../connectors/plugins/index.js';
import type { TaskRecord } from '../contracts/domain.js';

/**
 * What a tool can change. `internal_write` changes Dailybot's own records (Bots, plans, proposals, memory) and goes
 * through the action guard; `local_exec` changes the user's machine and goes through the computer approval cards;
 * `external_send` writes to an outside service and only ever creates a card that the external action protocol sends.
 */
type ToolEffect = 'read' | 'internal_write' | 'local_exec' | 'external_send';
type ToolOrigin = 'chat' | 'routine' | 'delegation' | 'group';

export interface ToolSpec {
  name: string;
  /** Shown on the task's step list. */
  label: string;
  effect: ToolEffect;
  /** Task origins that may see the tool; reply retries and summaries never get tools. */
  origins: readonly ToolOrigin[];
  /** Only the main assistant creates Bots and hands work to them. */
  mainOnly?: boolean;
  /** Real-world tools stay out of simulation; the simulation tool stays out of real runs. */
  runs: 'live' | 'offline' | 'any';
  /**
   * `web`: the Bot's web capability is on; `search`: that, plus a configured search provider; `chat`: the task reads
   * the chat (a revision of a result works on that result, so it does not search the chat either); `skills`: the task
   * froze at least one skill.
   */
  needs?: 'web' | 'search' | 'chat' | 'skills';
  /** A connector tool: visible only when the task's frozen grants include this connector. */
  connector?: string;
  connectorName?: string;
  acceptsSource?: (resource: string) => boolean;
  /** Sends text the model chose to a host outside Dailybot and the user's granted connectors. */
  outbound?: true;
  /** Hidden when a confirmed hand-off card sent the task: its words are the main assistant's, not the user's. */
  notFromCard?: true;
}

const ANY_ORIGIN: readonly ToolOrigin[] = ['chat', 'routine', 'delegation'];
const USER_CHAT: readonly ToolOrigin[] = ['chat'];
/**
 * A group's host reads and hands off to the group's members, nothing more: no Bots, plans, memory, Library or skill
 * drafts, chat search, commands or connectors there; those stay in each assistant's own chat. It may ask a question card
 * or publish a Page explicitly authorized by the current user (the Page service checks authorship and scope).
 */
const READ_WITH_GROUP: readonly ToolOrigin[] = [...ANY_ORIGIN, 'group'];
const CHAT_AND_GROUP: readonly ToolOrigin[] = ['chat', 'group'];
export const LOAD_APP_TOOLS = 'load_app_tools';

export const TOOL_SPECS: readonly ToolSpec[] = [
  { name: 'simulate_work', label: '模拟处理', effect: 'read', origins: READ_WITH_GROUP, runs: 'offline' },
  { name: LOAD_APP_TOOLS, label: '加载应用读取工具', effect: 'read', origins: USER_CHAT, runs: 'live' },
  { name: 'create_bot', label: '创建 Bot', effect: 'internal_write', origins: USER_CHAT, mainOnly: true, runs: 'any' },
  { name: 'manage_routine', label: '管理计划', effect: 'internal_write', origins: USER_CHAT, runs: 'any' },
  {
    name: 'delegate_to_bot',
    label: '交给专业 Bot',
    effect: 'internal_write',
    origins: CHAT_AND_GROUP,
    mainOnly: true,
    runs: 'any',
  },
  {
    name: 'publish_page', label: '发布文档', effect: 'internal_write', origins: ['chat', 'group', 'delegation'], runs: 'any',
  },
  { name: 'library_search', label: '检索资料', effect: 'read', origins: READ_WITH_GROUP, runs: 'any' },
  { name: 'library_read', label: '读取资料', effect: 'read', origins: READ_WITH_GROUP, runs: 'any' },
  { name: 'search_conversations', label: '查找以前的聊天', effect: 'read', origins: USER_CHAT, runs: 'any', needs: 'chat' },
  { name: 'web_fetch', label: '读取网页', effect: 'read', origins: READ_WITH_GROUP, runs: 'any', needs: 'web', outbound: true },
  { name: 'web_search', label: '联网搜索', effect: 'read', origins: READ_WITH_GROUP, runs: 'any', needs: 'search', outbound: true },
  { name: 'weather_forecast', label: '查询天气', effect: 'read', origins: READ_WITH_GROUP, runs: 'live', outbound: true },
  { name: 'run_command', label: '运行命令', effect: 'local_exec', origins: ANY_ORIGIN, runs: 'live' },
  { name: 'propose_memory', label: '提议记忆', effect: 'internal_write', origins: USER_CHAT, runs: 'live' },
  { name: 'ask_user', label: '向你提问', effect: 'internal_write', origins: CHAT_AND_GROUP, runs: 'live' },
  { name: 'use_skill', label: '读取技能', effect: 'read', origins: READ_WITH_GROUP, runs: 'any', needs: 'skills' },
  { name: 'library_write', label: '写资料草稿', effect: 'internal_write', origins: USER_CHAT, runs: 'live' },
  { name: 'propose_skill', label: '写技能草稿', effect: 'internal_write', origins: USER_CHAT, runs: 'live' },
  // 动态 (R7-02 C, branch): the user's chat or a plan run; never a hand-off, a group or a mail-triggered run.
  {
    name: 'publish_digest', label: '发布动态', effect: 'internal_write', origins: ['chat', 'routine'], runs: 'any', notFromCard: true,
  },
  { name: 'propose_goal', label: '提议目标', effect: 'internal_write', origins: USER_CHAT, runs: 'live', needs: 'chat' },
  // A correction is made in the chat; a revision of a result works on that result, not on the assistant's role.
  {
    name: 'propose_profile_change',
    label: '提议修改职责',
    effect: 'internal_write',
    origins: USER_CHAT,
    runs: 'live',
    needs: 'chat',
  },
];

function connectorToolSpecs(plugins: readonly AnyConnectorPlugin[]): ToolSpec[] {
  return plugins.flatMap(plugin => [
    ...plugin.readTools.map((tool): ToolSpec => ({
      name: tool.name, label: tool.label, effect: 'read', origins: ANY_ORIGIN, runs: 'any',
      connector: plugin.manifest.id, connectorName: plugin.manifest.name,
      acceptsSource: id => resourceFits(plugin, tool, id),
    })),
    ...plugin.writeTools.map((tool): ToolSpec => ({
      name: tool.name, label: tool.label, effect: 'external_send', origins: USER_CHAT, runs: 'any',
      connector: plugin.manifest.id, connectorName: plugin.manifest.name,
    })),
  ]);
}

/** The built-in tools plus the built-in connectors' tools; tests pass their own plugins instead. */
export function allToolSpecs(plugins: readonly AnyConnectorPlugin[] = CONNECTOR_PLUGINS): ToolSpec[] {
  return [...TOOL_SPECS, ...connectorToolSpecs(plugins)];
}

const LABELS = new Map(allToolSpecs().map(spec => [spec.name, spec.label]));

/** Every tool handed to Pi must be registered here; an unknown one stops the host from starting. */
export function assertRegistered(names: readonly string[], specs: readonly ToolSpec[] = allToolSpecs()): void {
  const known = new Set(specs.map(spec => spec.name));
  const unknown = names.filter(name => !known.has(name));
  if (unknown.length) throw new Error(`未登记的工具：${unknown.join('、')}`);
}

export function toolLabel(name: string): string {
  return LABELS.get(name) ?? name;
}

function originOf(task: TaskRecord): ToolOrigin | undefined {
  if (task.origin === 'reply' || task.origin === 'summary') return undefined;
  return task.origin ?? 'chat';
}

// Keep the user's selected task materials, skill instructions, questions and local result pages.
// Other sources, hand-offs and changes to the assistant are outside a one-source request.
const LOCAL_SOURCE_TOOLS = new Set(['simulate_work', 'library_search', 'library_read', 'use_skill', 'ask_user', 'publish_page']);

const APP_ALIASES: ReadonlyMap<string, string[]> = new Map([
  ['gitee', ['码云']], ['feishu', ['lark']], ['wecom', ['企微']], ['wecom-dayuan', ['大渊', '企微群', '企业微信群']],
  ['imap', ['邮箱', '邮件', 'inbox']],
]);
// Allow a discovery turn, a read and the final reply. Already scoped and background work keep their original path.
const DISCOVERY_REQUESTS = 3;

function canDiscover(task: TaskRecord): boolean {
  return task.origin === 'chat' && task.maxRequests >= DISCOVERY_REQUESTS && (task.connectorGrants?.length ?? 0) > 1
    && !task.appSource && !task.mailSnapshot && !task.sourceContext && !task.fromCard && !task.groupId
    && !task.parentTaskId && !task.steerFrom && !task.simulationRetryOf && !task.pageReference && !task.routineExecution;
}

function deferredReads(task: TaskRecord, allowed: readonly ToolSpec[]): Map<string, ToolSpec[]> {
  const deferred = new Map<string, ToolSpec[]>();
  const reads = allowed.filter(spec => spec.connector && spec.effect === 'read');
  if (new Set(reads.map(s => s.connector)).size < 2) return deferred;
  const prompt = task.prompt.toLowerCase();
  for (const grant of task.connectorGrants ?? []) {
    const id = grant.connectorId;
    const tools = reads.filter(spec => spec.connector === id);
    if (!tools.length) continue;
    const names = [id, tools[0].connectorName ?? id, ...(APP_ALIASES.get(id) ?? []), ...grant.resources];
    if (!names.some(name => name && prompt.includes(name.toLowerCase()))) deferred.set(id, tools);
  }
  return deferred;
}

/** Resolve the full authorization first. Discovery can only postpone a subset of those exact read tools. */
export function taskToolPlan(
  task: TaskRecord,
  context: { live: boolean; searchAvailable: boolean },
  available: readonly string[],
  specs: readonly ToolSpec[] = allToolSpecs()
) {
  const origin = originOf(task);
  const web = Boolean(task.capabilities?.web);
  const catalog = context.live && available.includes(LOAD_APP_TOOLS) && canDiscover(task);
  const byName = new Map(specs.map(spec => [spec.name, spec]));
  const visible = available.filter(name => {
    const spec = byName.get(name);
    if (!spec || !origin || !spec.origins.includes(origin)) return false;
    if (name === LOAD_APP_TOOLS && !catalog) return false;
    if (spec.mainOnly && !task.botSnapshot.isMain) return false;
    if (spec.notFromCard && task.fromCard) return false;
    // Anyone who can mail the user can start a mail-triggered run (R2-19), so it only reads: no command, no write,
    // and nothing that could carry the assistant's materials to a host the mail names.
    if (task.mailSnapshot && (spec.effect !== 'read' || spec.outbound)) return false;
    // Connecting after a simulated reply authorizes a real answer, without replaying its saved actions or cards.
    if ((task.simulationRetryOf || task.steerFrom) && spec.effect !== 'read') return false;
    if (task.appSource) {
      if (spec.connector) {
        if (spec.effect !== 'read' || spec.connector !== task.appSource.connectorId) return false;
        if (!spec.acceptsSource?.(task.appSource.resource)) return false;
      } else if (!LOCAL_SOURCE_TOOLS.has(name)) return false;
    }
    if (spec.runs === 'live' && !context.live) return false;
    if (spec.runs === 'offline' && context.live) return false;
    if (spec.connector) {
      const grant = task.connectorGrants?.find(g => g.connectorId === spec.connector);
      if (!grant?.resources.length) return false;
      // Outside discovery, keep the original descriptors and their resource-specific denial messages.
      if (catalog && spec.effect === 'read' && spec.acceptsSource && !grant.resources.some(spec.acceptsSource)) return false;
    }
    if (spec.needs === 'web') return web;
    if (spec.needs === 'search') return web && context.searchAvailable;
    if (spec.needs === 'chat') return !task.sourceContext;
    if (spec.needs === 'skills') return Boolean(task.skillSnapshot?.length);
    return true;
  });
  const initial = new Set(visible);
  const deferred = initial.has(LOAD_APP_TOOLS)
    ? deferredReads(task, specs.filter(spec => initial.has(spec.name)))
    : new Map<string, ToolSpec[]>();
  if (!deferred.size) initial.delete(LOAD_APP_TOOLS);
  for (const tools of deferred.values()) for (const tool of tools) initial.delete(tool.name);
  return { initial, deferred };
}

/** The initial tools this task may see, out of the ones the host has. */
export function visibleToolNames(
  task: TaskRecord,
  context: { live: boolean; searchAvailable: boolean },
  available: readonly string[],
  specs: readonly ToolSpec[] = allToolSpecs()
): Set<string> {
  return taskToolPlan(task, context, available, specs).initial;
}
