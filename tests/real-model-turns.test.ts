import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import { deliverableTitle, isDeliverable } from '../src/contracts/deliverable.js';
import { updateComputerSettings } from '../src/computer/settings.js';

/**
 * Real-model turns recorded during acceptance, replayed offline: the Faux provider answers with exactly what the
 * real model sent, and the host, guards, proposals and projections run for real. No model request is made.
 */
type Turn = { tool: string; args: Record<string, unknown> } | { text: string };
type Words = { includes?: string[]; excludes?: string[] };
interface RecordedCase {
  id: string;
  source: string;
  prompt: string;
  setup?: { computer?: 'always' | 'ask' | 'off'; library?: { title: string; content: string }[] };
  turns: Turn[];
  expect: {
    tools?: Words;
    results?: ('executed' | 'proposed' | 'rejected' | 'error')[];
    toolResults?: Words[];
    steps?: [string, string][];
    routine?: string;
    proposals?: string[];
    deliverable?: boolean;
    deliverableTitle?: string;
    response?: Words;
    instructions?: Words;
    libraryContext?: number;
    librarySnapshot?: number;
  };
}

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const cases: RecordedCase[] = JSON.parse(
  await readFile(resolve(process.cwd(), 'tests/fixtures/real-model-turns.json'), 'utf8')
);

// Recorded times are relative ("{{in:2m}}"), so a replay schedules into the future like the original run did.
function resolveTimes(value: unknown): unknown {
  if (typeof value === 'string') {
    const relative = /^\{\{in:(\d+)m\}\}$/u.exec(value);
    return relative ? new Date(Date.now() + Number(relative[1]) * 60_000).toISOString() : value;
  }
  if (Array.isArray(value)) return value.map(resolveTimes);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, resolveTimes(inner)]));
  }
  return value;
}

function lastToolResult(context: Context): { text: string; isError: boolean } | undefined {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return undefined;
  return { text: last.content.map(part => (part.type === 'text' ? part.text : '')).join(''), isError: last.isError };
}

function outcome(result: { text: string; isError: boolean }): string {
  if (result.isError) return 'error';
  if (result.text.startsWith('{"rejected":true')) return 'rejected';
  if (result.text.startsWith('{"proposed":true')) return 'proposed';
  return 'executed';
}

function checkWords(actual: string, words: Words | undefined, label: string) {
  for (const word of words?.includes ?? []) expect(actual, `${label} includes`).toContain(word);
  for (const word of words?.excludes ?? []) expect(actual, `${label} excludes`).not.toContain(word);
}

let dir: string | undefined;
let app: Application | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('recorded real-model turns', () => {
  it.each(cases.map(c => [c.id, c] as const))('%s', async (_id, recorded) => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-recorded-'));
    const handle = fauxProvider({
      provider: 'recorded',
      models: [{ id: 'replay', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
    });
    const offered: string[] = [];
    const system: string[] = [];
    const results: { text: string; isError: boolean }[] = [];
    handle.appendResponses(recorded.turns.map((turn, index): FauxResponseFactory => async context => {
      if (index === 0) {
        for (const message of context.messages) {
          if (message.role !== 'system') continue;
          system.push(JSON.stringify(message));
          offered.push(...(message.toolsAdded ?? []).map(tool => tool.name));
        }
      }
      const result = lastToolResult(context);
      if (result) results.push(result);
      if ('text' in turn) return fauxAssistantMessage(fauxText(turn.text));
      const args = resolveTimes(turn.args) as Parameters<typeof fauxToolCall>[1];
      return fauxAssistantMessage(fauxToolCall(turn.tool, args, { id: `call-${index}` }), { stopReason: 'toolUse' });
    }));
    app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
    if (recorded.setup?.computer) updateComputerSettings(app.store, { execution: recorded.setup.computer });
    const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
    for (const [index, note] of (recorded.setup?.library ?? []).entries()) {
      app.workspace.addLibrary(main.botId, { ...note, requestId: `recorded-note-${index}` });
    }

    const sent = app.tasks.send(main.botId, recorded.prompt, `recorded-${recorded.id}`);
    await app.waitForTask(sent.taskId, WAIT_MS);
    const task = app.tasks.get(sent.taskId);
    const want = recorded.expect;

    expect(task.status, task.error).toBe('succeeded');
    // A host that stopped asking the model early would otherwise pass with recorded turns left unused.
    expect(handle.getPendingResponseCount()).toBe(0);
    checkWords(offered.join(' '), want.tools, 'offered tools');
    checkWords(system.join('\n'), want.instructions, 'instructions');
    if (want.results) expect(results.map(outcome)).toEqual(want.results);
    for (const [index, words] of (want.toolResults ?? []).entries()) {
      checkWords(results[index]?.text ?? '', words, `tool result ${index}`);
    }
    if (want.steps) expect(app.tasks.steps(task.taskId).map(s => [s.label, s.status])).toEqual(want.steps);
    if (want.routine) expect(task.routineResult?.action).toBe(want.routine);
    if (want.proposals) {
      expect(app.proposals.listForTask(task.taskId).map(p => `${p.tool}:${p.status}`)).toEqual(want.proposals);
    }
    if (want.deliverable !== undefined) expect(isDeliverable(task.response ?? '')).toBe(want.deliverable);
    if (want.deliverableTitle) expect(deliverableTitle(task.response ?? '')).toBe(want.deliverableTitle);
    checkWords(task.response ?? '', want.response, 'response');
    if (want.libraryContext !== undefined) expect(task.libraryContext ?? []).toHaveLength(want.libraryContext);
    if (want.librarySnapshot !== undefined) expect(task.librarySnapshot ?? []).toHaveLength(want.librarySnapshot);
  });
});
