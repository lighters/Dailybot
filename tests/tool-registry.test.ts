import { describe, expect, it } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { assertRegistered, TOOL_SPECS, toolLabel, visibleToolNames } from '../src/tools/registry.js';

function task(fields: Partial<TaskRecord>): TaskRecord {
  return { botSnapshot: { isMain: true }, capabilities: { web: false }, ...fields } as TaskRecord;
}

const ALL = TOOL_SPECS.map(spec => spec.name);
const visible = (t: TaskRecord, live: boolean, searchAvailable = false) =>
  [...visibleToolNames(t, { live, searchAvailable }, ALL)].sort();

describe('tool registry', () => {
  it('lists every tool with its effect, as the acceptance snapshot', () => {
    expect(TOOL_SPECS.map(spec => `${spec.name}:${spec.effect}`)).toEqual([
      'simulate_work:read',
      'load_app_tools:read',
      'create_bot:internal_write',
      'manage_routine:internal_write',
      'delegate_to_bot:internal_write',
      'publish_page:internal_write',
      'library_search:read',
      'library_read:read',
      'search_conversations:read',
      'web_fetch:read',
      'web_search:read',
      'weather_forecast:read',
      'run_command:local_exec',
      'propose_memory:internal_write',
      'ask_user:internal_write',
      'use_skill:read',
      'library_write:internal_write',
      'propose_skill:internal_write',
      'publish_digest:internal_write',
      'propose_goal:internal_write',
      'propose_profile_change:internal_write',
    ]);
  });

  it('keeps tools that change Dailybot to the user chat; a group host may only hand off to its members or ask', () => {
    const inGroups = new Set(['delegate_to_bot', 'ask_user']);
    // The one exception (R7-02 C, branch): a plan run may publish its own reply's 动态 card, which changes nothing else.
    const ownReply = new Set(['publish_digest']);
    for (const spec of TOOL_SPECS.filter(s => s.effect === 'internal_write')) {
      const origins = spec.name === 'publish_page' ? ['chat', 'group', 'delegation']
        : inGroups.has(spec.name) ? ['chat', 'group'] : ownReply.has(spec.name) ? ['chat', 'routine'] : ['chat'];
      expect(spec.origins, spec.name).toEqual(origins);
    }
  });

  it('gives a group host read tools, hand-off and a question card only, live or simulated', () => {
    expect(visible(task({ origin: 'group' }), true)).toEqual([
      'ask_user', 'delegate_to_bot', 'library_read', 'library_search', 'publish_page', 'weather_forecast',
    ]);
    expect(visible(task({ origin: 'group', capabilities: { web: true } }), true, true)).toEqual([
      'ask_user', 'delegate_to_bot', 'library_read', 'library_search', 'publish_page', 'weather_forecast', 'web_fetch', 'web_search',
    ]);
    expect(visible(task({ origin: 'group' }), false))
      .toEqual(['delegate_to_bot', 'library_read', 'library_search', 'publish_page', 'simulate_work']);
    const forbidden = ['create_bot', 'manage_routine', 'search_conversations', 'propose_memory', 'library_write', 'propose_skill',
      'propose_profile_change', 'propose_goal', 'run_command'];
    for (const name of forbidden) expect(visible(task({ origin: 'group' }), true)).not.toContain(name);
  });

  it('offers the main assistant in a live chat its full set', () => {
    expect(visible(task({ origin: 'chat' }), true)).toEqual([
      'ask_user', 'create_bot', 'delegate_to_bot', 'library_read', 'library_search', 'library_write', 'manage_routine',
      'propose_goal', 'propose_memory', 'propose_profile_change', 'propose_skill', 'publish_digest', 'publish_page', 'run_command',
      'search_conversations', 'weather_forecast',
    ]);
  });

  it('gives a delegated task no tool that changes Dailybot', () => {
    expect(visible(task({ origin: 'delegation', botSnapshot: { isMain: false } as TaskRecord['botSnapshot'] }), true))
      .toEqual(['library_read', 'library_search', 'publish_page', 'run_command', 'weather_forecast']);
  });

  it('keeps bot creation and hand-off to the main assistant', () => {
    expect(visible(task({ origin: 'chat', botSnapshot: { isMain: false } as TaskRecord['botSnapshot'] }), true))
      .toEqual([
        'ask_user', 'library_read', 'library_search', 'library_write', 'manage_routine', 'propose_goal', 'propose_memory',
        'propose_profile_change', 'propose_skill', 'publish_digest', 'publish_page', 'run_command',
        'search_conversations', 'weather_forecast',
      ]);
  });

  it('treats a task without an origin as the user chat', () => {
    expect(visible(task({}), true)).toEqual(visible(task({ origin: 'chat' }), true));
  });

  it('gives a scheduled run read tools and commands, and nothing that changes Dailybot beyond its own 动态 card', () => {
    expect(visible(task({ origin: 'routine' }), true))
      .toEqual(['library_read', 'library_search', 'publish_digest', 'run_command', 'weather_forecast']);
  });

  it('keeps plan and Bot tools in an offline chat', () => {
    expect(visible(task({ origin: 'chat' }), false))
      .toEqual([
        'create_bot', 'delegate_to_bot', 'library_read', 'library_search', 'manage_routine', 'publish_digest', 'publish_page',
        'search_conversations', 'simulate_work',
      ]);
  });

  it('gives reply retries and summaries no tools', () => {
    expect(visible(task({ origin: 'reply' }), true)).toEqual([]);
    expect(visible(task({ origin: 'summary' }), false)).toEqual([]);
  });

  it('opens web tools only with the web capability, and search only with a provider', () => {
    const web = task({ origin: 'chat', capabilities: { web: true } });
    expect(visible(web, true)).toContain('web_fetch');
    expect(visible(web, true)).not.toContain('web_search');
    expect(visible(web, true, true)).toContain('web_search');
    expect(visible(task({ origin: 'chat' }), true, true)).not.toContain('web_search');
  });

  it('keeps real-world tools out of simulation and the simulation tool out of real runs', () => {
    const offline = visible(task({ origin: 'chat' }), false);
    expect(offline).toContain('simulate_work');
    for (const name of ['weather_forecast', 'run_command', 'propose_memory']) expect(offline).not.toContain(name);
    expect(visible(task({ origin: 'chat' }), true)).not.toContain('simulate_work');
  });

  it('refuses to start with an unregistered tool; optional services may leave registered tools out', () => {
    expect(() => assertRegistered([...ALL, 'send_email'])).toThrow('send_email');
    expect(() => assertRegistered(ALL.filter(name => name !== 'library_read'))).not.toThrow();
    expect(() => assertRegistered(ALL)).not.toThrow();
  });

  it('names each step from the registry', () => {
    expect(toolLabel('library_search')).toBe('检索资料');
    expect(toolLabel('unknown_tool')).toBe('unknown_tool');
  });
});
