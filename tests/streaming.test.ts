import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { projectSteps } from '../src/runtime/step-projection.js';
import type { AgentEvent, AgentEventStream, EntryRecord } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai/providers/faux';

interface SseFrame {
  id?: string;
  event?: string;
  data?: string;
  raw: string;
}

async function readSseFramesUntil(
  response: Response,
  predicate: (frame: SseFrame) => boolean,
  timeoutMs = 6000
): Promise<SseFrame[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const results: SseFrame[] = [];

  const timer = setTimeout(() => {
    reader.cancel();
  }, timeoutMs);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        if (!block.trim()) continue;
        const frame: SseFrame = { raw: block };
        for (const line of block.split('\n')) {
          if (line.startsWith('id: ')) {
            frame.id = line.slice(4).trim();
          } else if (line.startsWith('event: ')) {
            frame.event = line.slice(7).trim();
          } else if (line.startsWith('data: ')) {
            frame.data = line.slice(6);
          }
        }
        results.push(frame);
        if (predicate(frame)) return results;
      }
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel();
  }
  return results;
}

describe('streaming assistant text (R1-02)', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dailybot-streaming-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('projects accumulated text on message_update without persisting delta', () => {
    const deltas: { taskId: string; text: string }[] = [];
    const steps: unknown[] = [];
    let eventHandler: ((events: readonly AgentEvent[], context: Context) => Promise<void>) | undefined;

    const mockStream: AgentEventStream = {
      snapshot: {
        type: 'snapshot',
        entries: [],
        tools: [],
        compactions: [],
        inbox: [],
        agent: {},
        usage: { models: {}, tools: {} },
      },
      start(listener) {
        eventHandler = listener;
      },
      stop: async () => ({ reason: 'stopped' as const }),
      closed: Promise.resolve({ reason: 'stopped' as const }),
    };

    projectSteps(
      'task-test-1',
      mockStream,
      step => steps.push(step),
      delta => deltas.push(delta)
    );

    expect(eventHandler).toBeDefined();

    // 1. Initial text start
    void eventHandler!(
      [
        {
          type: 'message_start',
          message: fauxAssistantMessage(fauxText('你好')),
        },
      ],
      BACKGROUND_CONTEXT
    );
    expect(deltas).toEqual([{ taskId: 'task-test-1', text: '你好' }]);

    const sampleUsage = {
      input: 0,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };

    // 2. Stream chunk 1
    void eventHandler!(
      [
        {
          type: 'message_update',
          usage: sampleUsage,
          changes: [{ type: 'text_delta', contentIndex: 0, delta: '，我是' }],
        },
      ],
      BACKGROUND_CONTEXT
    );
    expect(deltas).toHaveLength(2);
    expect(deltas[1]).toEqual({ taskId: 'task-test-1', text: '你好，我是' });

    // 3. Stream chunk 2
    void eventHandler!(
      [
        {
          type: 'message_update',
          usage: { ...sampleUsage, output: 5, totalTokens: 5 },
          changes: [{ type: 'text_delta', contentIndex: 0, delta: 'Dailybot。' }],
        },
      ],
      BACKGROUND_CONTEXT
    );
    expect(deltas).toHaveLength(3);
    expect(deltas[2]).toEqual({ taskId: 'task-test-1', text: '你好，我是Dailybot。' });
  });

  it('delivers delta frames over SSE during task execution and matches persisted result', async () => {
    let app: Application | undefined;
    let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;

    try {
      app = await openApplication({
        dataDir: tempDir,
        maxRequests: 10,
        delayMs: 0,
        testSimulation: true,
        testHooks: { tokensPerSecond: 200 },
      });
      server = await createHttpServer(app);
      await server.listen({ host: '127.0.0.1', port: 0 });
      const port = (server.server.address() as AddressInfo).port;

      const bot = app.bots.list()[0];

      // Connect to SSE stream
      const sseRes = await fetch(`http://127.0.0.1:${port}/api/events`);
      expect(sseRes.status).toBe(200);

      // Send chat message
      const task = app.tasks.send(bot.botId, '请帮我写一段自我介绍', 'req-stream-1');

      // Read frames until we receive at least one delta frame
      const frames = await readSseFramesUntil(
        sseRes,
        frame => frame.event === 'delta'
      );

      const deltaFrames = frames.filter(f => f.event === 'delta');
      expect(deltaFrames.length).toBeGreaterThanOrEqual(1);

      const firstDelta = JSON.parse(deltaFrames[0].data!) as { taskId: string; text: string };
      expect(firstDelta.taskId).toBe(task.taskId);
      expect(firstDelta.text.length).toBeGreaterThan(0);

      // Wait for task completion
      const settled = await app.waitForTask(task.taskId);
      expect(settled.status).toBe('succeeded');

      // Persisted message in chat matches final response
      const chatMessages = app.tasks.chat(bot.botId);
      const assistantMsg = chatMessages.find(m => m.taskId === task.taskId && m.role === 'assistant');
      expect(assistantMsg).toBeDefined();
      expect(assistantMsg?.content).toBe(settled.response);

      // In-flight delta is cleaned up
      expect(app.activeDeltas().some(d => d.taskId === task.taskId)).toBe(false);
    } finally {
      await server?.close();
      await app?.close();
    }
  });

  it('replays active delta frames on reconnect for in-flight tasks', async () => {
    let app: Application | undefined;

    try {
      app = await openApplication({
        dataDir: tempDir,
        maxRequests: 10,
        delayMs: 0,
        testSimulation: true,
      });

      // Broadcast an in-flight delta
      app.runtime.broadcastDelta({ taskId: 'task-in-flight', text: '正在分析中…' });
      expect(app.activeDeltas()).toEqual([{ taskId: 'task-in-flight', text: '正在分析中…' }]);

      const server = await createHttpServer(app);
      await server.listen({ host: '127.0.0.1', port: 0 });
      const port = (server.server.address() as AddressInfo).port;

      // Connecting to /api/events immediately receives the active delta
      const sseRes = await fetch(`http://127.0.0.1:${port}/api/events`);
      const frames = await readSseFramesUntil(
        sseRes,
        frame => frame.event === 'delta'
      );

      const deltaFrame = frames.find(f => f.event === 'delta');
      expect(deltaFrame).toBeDefined();
      const payload = JSON.parse(deltaFrame!.data!) as { taskId: string; text: string };
      expect(payload).toEqual({ taskId: 'task-in-flight', text: '正在分析中…' });

      await server.close();
    } finally {
      await app?.close();
    }
  });
});

describe('reasoning leaked into reply text', () => {
  it('streams only the part after an orphaned closing think tag', () => {
    const deltas: { taskId: string; text: string }[] = [];
    let handler: ((events: readonly AgentEvent[], context: Context) => Promise<void>) | undefined;
    const stream: AgentEventStream = {
      snapshot: {
        type: 'snapshot', entries: [], tools: [], compactions: [], inbox: [], agent: {},
        usage: { models: {}, tools: {} },
      },
      start(listener) {
        handler = listener;
      },
      stop: async () => ({ reason: 'stopped' as const }),
      closed: Promise.resolve({ reason: 'stopped' as const }),
    };
    projectSteps('task-leak', stream, () => {}, delta => deltas.push(delta));
    const leaked = '不要说已经记住。instruction 被拒绝，再试一次</think>请点下方确认。';
    void handler!([{ type: 'message_start', message: fauxAssistantMessage(fauxText(leaked)) }], BACKGROUND_CONTEXT);
    expect(deltas).toEqual([{ taskId: 'task-leak', text: '请点下方确认。' }]);
  });
});

describe('a guarded tool that refuses the action', () => {
  it('shows the step as failed, so it does not read as a card that was made', () => {
    const steps: { status: string }[] = [];
    let handler: ((events: readonly AgentEvent[], context: Context) => Promise<void>) | undefined;
    const stream: AgentEventStream = {
      snapshot: {
        type: 'snapshot', entries: [], tools: [], compactions: [], inbox: [], agent: {},
        usage: { models: {}, tools: {} },
      },
      start(listener) {
        handler = listener;
      },
      stop: async () => ({ reason: 'stopped' as const }),
      closed: Promise.resolve({ reason: 'stopped' as const }),
    };
    projectSteps('task-refused', stream, step => steps.push(step));
    const refused = JSON.stringify({ rejected: true, reason: '记忆内容必须包含用户的原话' });
    const entry = {
      model: [{ role: 'toolResult', toolCallId: 'c1', toolName: 'propose_memory', isError: false,
        content: [{ type: 'text', text: refused }] }],
    } as unknown as EntryRecord;
    void handler!([
      { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'propose_memory', args: {} },
      { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'propose_memory', entry },
    ], BACKGROUND_CONTEXT);
    expect(steps.at(-1)?.status).toBe('failed');
  });
});
