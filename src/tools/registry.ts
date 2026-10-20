import type { TaskRecord } from '../contracts/domain.js';

/**
 * What a tool can change. `internal_write` changes Dailybot's own records (Bots, plans, proposals, memory) and goes
 * through the action guard; `local_exec` changes the user's machine and goes through the computer approval cards.
 * A tool that sends anything outside needs the external action protocol (R4-02) before it can be registered.
 */
export type ToolEffect = 'read' | 'internal_write' | 'local_exec';
type ToolOrigin = 'chat' | 'routine' | 'delegation';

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
  /** `web`: the Bot's web capability is on; `search`: that, plus a configured search provider. */
  needs?: 'web' | 'search';
}

const ANY_ORIGIN: readonly ToolOrigin[] = ['chat', 'routine', 'delegation'];
const USER_CHAT: readonly ToolOrigin[] = ['chat'];

export const TOOL_SPECS: readonly ToolSpec[] = [
  { name: 'simulate_work', label: '模拟处理', effect: 'read', origins: ANY_ORIGIN, runs: 'offline' },
  { name: 'create_bot', label: '创建 Bot', effect: 'internal_write', origins: USER_CHAT, mainOnly: true, runs: 'any' },
  { name: 'manage_routine', label: '管理计划', effect: 'internal_write', origins: USER_CHAT, runs: 'any' },
  {
    name: 'delegate_to_bot',
    label: '交给专业 Bot',
    effect: 'internal_write',
    origins: USER_CHAT,
    mainOnly: true,
    runs: 'any',
  },
  { name: 'library_search', label: '检索资料', effect: 'read', origins: ANY_ORIGIN, runs: 'any' },
  { name: 'library_read', label: '读取资料', effect: 'read', origins: ANY_ORIGIN, runs: 'any' },
  { name: 'web_fetch', label: '读取网页', effect: 'read', origins: ANY_ORIGIN, runs: 'any', needs: 'web' },
  { name: 'web_search', label: '联网搜索', effect: 'read', origins: ANY_ORIGIN, runs: 'any', needs: 'search' },
  { name: 'weather_forecast', label: '查询天气', effect: 'read', origins: ANY_ORIGIN, runs: 'live' },
  { name: 'run_command', label: '运行命令', effect: 'local_exec', origins: ANY_ORIGIN, runs: 'live' },
  { name: 'propose_memory', label: '提议记忆', effect: 'internal_write', origins: USER_CHAT, runs: 'live' },
];

const SPECS = new Map(TOOL_SPECS.map(spec => [spec.name, spec]));

/** Every tool handed to Pi must be registered here; an unknown one stops the host from starting. */
export function assertRegistered(names: readonly string[]): void {
  const unknown = names.filter(name => !SPECS.has(name));
  if (unknown.length) throw new Error(`未登记的工具：${unknown.join('、')}`);
}

export function toolLabel(name: string): string {
  return SPECS.get(name)?.label ?? name;
}

function originOf(task: TaskRecord): ToolOrigin | undefined {
  if (task.origin === 'reply' || task.origin === 'summary') return undefined;
  return task.origin ?? 'chat';
}

/** The tools this task may see, out of the ones the host has. */
export function visibleToolNames(
  task: TaskRecord,
  context: { live: boolean; searchAvailable: boolean },
  available: readonly string[]
): Set<string> {
  const origin = originOf(task);
  const web = Boolean(task.capabilities?.web);
  const visible = available.filter(name => {
    const spec = SPECS.get(name);
    if (!spec || !origin || !spec.origins.includes(origin)) return false;
    if (spec.mainOnly && !task.botSnapshot.isMain) return false;
    if (spec.runs === 'live' && !context.live) return false;
    if (spec.runs === 'offline' && context.live) return false;
    if (spec.needs === 'web') return web;
    if (spec.needs === 'search') return web && context.searchAvailable;
    return true;
  });
  return new Set(visible);
}
