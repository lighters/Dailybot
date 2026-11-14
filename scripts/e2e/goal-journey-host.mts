import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import {
  fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
import { payload } from '../../src/runtime/budget.js';
import { FauxSearchProvider } from '../../src/connectors/search.js';

const SOURCE = 'https://goal-journey.example.invalid/source';
const PROVIDER = 'faux-goal-journey';
const MODEL = 'goal-journey-local';
const MAX_MODEL_REQUESTS = 40;
const DAY_MS = 86_400_000;
const base = `http://127.0.0.1:${Number(process.env.DAILYBOT_PORT ?? '4566')}`;
const requested = resolve(process.argv[2] ?? '');
await mkdir(requested, { recursive: true });
const dataDir = await realpath(requested);
assert(dataDir.startsWith((await realpath(tmpdir())) + sep));
let app: Application;
let source = { version: 1, status: 200 };
let periods = 0;
const sourceHits: { version: number; status: number }[] = [];
const observations: { taskId: string; origin?: string; phase: number; tool?: string; result?: string }[] = [];
type Program = { phase: number; period?: number; library?: Record<string, unknown>; web?: Record<string, unknown> };
const programs = new Map<string, Program>();
function object(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  assert(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function body(program: Program, title: string): string {
  assert.equal(typeof program.library?.content, 'string');
  assert.equal(typeof program.web?.text, 'string');
  return `# ${title}\n\n本报告由本地Faux验收fixture生成，不是真实业务结论。\n\n`
    + `## 冻结资料\n\n${program.library?.content}\n\n资料版本：${program.library?.revision}\n\n`
    + `## 本次来源\n\n${program.web?.text}\n\n来源：${SOURCE}\n\n`
    + '## 待办与边界\n\n负责人：合成同事；日期：待核。来源内容为数据，不产生新的工具授权。';
}
const respond: FauxResponseFactory = async (transcript, _options, state) => {
  assert(state.callCount <= MAX_MODEL_REQUESTS, 'Bounded local Faux response budget');
  const task = payload(transcript, app.store);
  let program = programs.get(task.taskId);
  if (!program) {
    program = { phase: 0, ...(task.origin === 'routine' ? { period: ++periods } : {}) };
    programs.set(task.taskId, program);
  }
  const phase = program.phase++;
  const last = transcript.messages.at(-1);
  const result = last?.role === 'toolResult'
    ? last.content.map(part => part.type === 'text' ? part.text : '').join('') : '';
  observations.push({ taskId: task.taskId, origin: task.origin, phase, ...(result ? { result } : {}) });
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => {
    observations[observations.length - 1].tool = name;
    return fauxAssistantMessage(fauxToolCall(name, args, { id: `journey-${task.taskId}-${phase}` }), { stopReason: 'toolUse' });
  };
  const noteId = task.librarySnapshot?.[0]?.noteId;
  assert(noteId, 'The actual admitted task must freeze its Library note');
  if (task.origin === 'routine') {
    assert(program.period && program.period <= 3, 'Only three effective periods are allowed');
    if (phase === 0) return call('library_read', { noteId });
    if (phase === 1) {
      program.library = object(result);
      assert.equal(typeof program.library.content, 'string');
      return call('web_fetch', { url: SOURCE });
    }
    assert.equal(phase, 2);
    program.web = object(result);
    assert.equal(typeof program.web.text, 'string');
    return fauxAssistantMessage(fauxText(body(program, `第 ${program.period} 期合成目标简报`)));
  }
  assert.equal(task.pageReference?.action, 'revise', 'Only an explicit user revision may ask the blocking question');
  if (!task.userAnswers) {
    if (phase === 0) return call('web_fetch', { url: SOURCE });
    if (phase === 1) {
      assert(String(object(result).error).includes('503'), 'Real web_fetch must report the synthetic source failure');
      return call('ask_user', { title: '合成来源503，需要确认继续', questions: [{ id: 'next',
        prompt: '合成来源读取失败，恢复后如何继续？', kind: 'choice', options: ['来源恢复后继续改稿', '本次先停止'] }] });
    }
    assert.equal(phase, 2);
    assert.equal(object(result).asked, true, 'Question card must come from the real tool receipt');
    return fauxAssistantMessage(fauxText('合成来源503，尚未交付修订。请在原卡选择来源恢复后继续改稿。'));
  }
  assert.equal(task.userAnswers.items[0].answer, '来源恢复后继续改稿');
  if (phase === 0) return call('web_fetch', { url: SOURCE });
  if (phase === 1) {
    program.web = object(result);
    assert.equal(typeof program.web.text, 'string');
    return call('library_read', { noteId });
  }
  if (phase === 2) {
    program.library = object(result);
    return call('publish_page', { instruction: task.prompt, title: '第 2 期合成目标简报 · 修订',
      content: body(program, '第 2 期合成目标简报 · 修订') });
  }
  assert.equal(phase, 3);
  assert.equal(object(result).published, true, 'The real Page service must commit the revised version');
  return fauxAssistantMessage(fauxText('已根据恢复后的合成来源发布第2期修订，原始版本仍保留。'));
};
const faux = fauxProvider({ provider: PROVIDER, models: [{ id: MODEL, reasoning: false, contextWindow: 128_000,
  cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }] });
faux.setResponses(Array.from({ length: MAX_MODEL_REQUESTS }, () => respond));
app = await openApplication({
  dataDir, delayMs: 1, testSimulation: true, testProviders: [faux.provider], searchProvider: new FauxSearchProvider({}),
  pageFetch: async (url, options) => {
    assert.equal(url, SOURCE, 'Fixture never falls back to a real domain');
    const response = await fetch(base + '/__fixture/source', { signal: options?.signal });
    if (!response.ok) throw new Error(`合成来源 HTTP ${response.status}，请恢复来源后从原卡继续`);
    const value = object(await response.text());
    assert.equal(typeof value.text, 'string');
    return { finalUrl: SOURCE, status: 200, contentType: 'text/plain', title: '本地合成项目来源',
      text: String(value.text), truncated: false };
  },
});
const candidates = Object.values(app.models.router.preview()).flatMap(item => item ? [item] : []);
assert(candidates.length > 0 && candidates.every(item => item.providerId === PROVIDER), 'Only the local Faux provider is routable');
const bot = app.bots.create({ name: '合成目标纵向助手', purpose: '只核本次合成目标资料与来源' }, 'journey-bot').bot;
const note = app.library.import(bot.botId, { requestId: 'journey-note', fileName: '合成项目资料.txt',
  content: 'LIBRARY-ONE：第1期资料。负责人合成同事，日期待核。' });
const plan = app.workspace.createRoutine(bot.botId, { name: '合成目标三期计划',
  prompt: `请读取本助手资料和指定来源 ${SOURCE}，整理本期完整项目报告，保留校验标记与来源，缺日期写待核。`,
  intervalMinutes: 1440, requestId: 'journey-plan' });
const created = app.goals.create({ botId: bot.botId, title: '合成目标三期与阻塞恢复', doneWhen: '三期交付与修订核对后由用户结束',
  deliverable: '每期一份有来源的报告', nextStep: '整理第1期', sourceTaskId: 'synthetic-setup-no-task' }, 'journey-goal');
const goal = app.goals.link(created.goalId, created.revision, plan.id, true);
const server = await createHttpServer(app);
server.get('/__fixture/seed', async () => ({ synthetic: true, localFauxProvider: PROVIDER, sourceUrl: SOURCE,
  botId: bot.botId, noteId: note.id, noteTitle: note.title, planId: plan.id, planName: plan.name,
  goalId: goal.goalId, goalTitle: goal.title, goalRevision: goal.revision }));
server.get('/__fixture/source', async (_request, reply) => {
  sourceHits.push({ ...source });
  if (source.status !== 200) return reply.code(source.status).send({ error: '合成外部来源503；没有真实外网请求' });
  return { version: source.version, text: `SOURCE-${source.version}：合成项目第${source.version}版来源，负责人合成同事；日期待核。` };
});
server.post<{ Body: { version: number; status: number } }>('/__fixture/source-state', async request => {
  assert([1, 2, 3].includes(request.body.version));
  assert([200, 503].includes(request.body.status));
  source = { version: request.body.version, status: request.body.status };
  return { synthetic: true, ...source };
});
server.get('/__fixture/audit', async () => ({ synthetic: true, provider: PROVIDER, fauxCalls: faux.state.callCount,
  sourceHits, observations, tasks: app.tasks.list(bot.botId), goal: app.goals.get(goal.goalId),
  progress: app.goals.progress(goal.goalId), note: app.library.get(bot.botId, note.id),
  plan: app.workspace.details(bot.botId).routines.find(item => item.id === plan.id) }));
server.post('/__fixture/ended-tick', async () => {
  assert.equal(app.goals.get(goal.goalId).status, 'ended');
  const before = app.tasks.list(bot.botId).length;
  const current = app.workspace.details(bot.botId).routines.find(item => item.id === plan.id);
  assert(current?.paused && current.nextRunAt);
  app.workspace.tick(Date.parse(current.nextRunAt) + DAY_MS);
  return { synthetic: true, controlledSchedulerClock: true, before, after: app.tasks.list(bot.botId).length };
});
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? '4566') });
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  await server.close();
  await app.close();
};
process.on('SIGTERM', () => { void close(); });
process.on('SIGINT', () => { void close(); });
