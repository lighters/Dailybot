import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openApplication } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { ActionProposal, BotDefinition, TaskRecord } from '../src/contracts/domain.js';

// E1 (docs/plans/roadmap-backlog.md): end-to-end cases run against a fresh host in a temp directory with the offline
// Faux model. Verdicts read only what the HTTP API returns and the request ledger in product.sqlite.

type ChildExpectation = { bot: string; prompt?: string; material?: string; status?: TaskRecord['status'] };
export type EvalSpec = {
  /** Set when the offline model cannot show the behaviour; the case is reported as not covered, never as passed. */
  faux?: string;
  bots?: { name: string; purpose: string }[];
  /** `to` is an assistant's name, or 主助手 for the main assistant. */
  send: { to: string; content: string };
  expect: {
    status?: TaskRecord['status'];
    children?: ChildExpectation[];
    responseIncludes?: string[];
    maxRequests?: number;
    createdBot?: string;
    routines?: number;
    /** The summaries of the confirmation cards this message made, in order; [] means none. */
    cards?: string[];
  };
};
export type EvalCase = { id: string; title: string; spec: EvalSpec };
export type EvalResult = {
  id: string; title: string; verdict: 'pass' | 'fail' | 'not-covered'; requests?: number; notes: string[];
};

const MAIN_ASSISTANT = '主助手';
const TASK_TIMEOUT_MS = 15_000;
const SPEC_BLOCK = /```json\n([\s\S]*?)\n```/u;

/** A case file is Markdown for people plus one ```json block the runner checks. */
export function parseCase(id: string, markdown: string): EvalCase {
  const title = /^# (.+)$/mu.exec(markdown)?.[1].trim();
  const block = SPEC_BLOCK.exec(markdown)?.[1];
  if (!title || !block) throw new Error(`${id}：缺少一级标题或 json 判据块`);
  const spec = JSON.parse(block) as EvalSpec;
  if (typeof spec.send?.to !== 'string' || typeof spec.send.content !== 'string' || typeof spec.expect !== 'object') {
    throw new Error(`${id}：json 判据块要有 send.to、send.content 与 expect`);
  }
  return { id, title, spec };
}

type Observed = {
  task: TaskRecord; children: TaskRecord[]; requests: number; botNames: string[]; routines: number; cards: string[];
};

function judge(expect: EvalSpec['expect'], seen: Observed): string[] {
  const notes: string[] = [];
  if (expect.status && seen.task.status !== expect.status) notes.push(`任务状态是 ${seen.task.status}，应为 ${expect.status}`);
  for (const text of expect.responseIncludes ?? []) {
    if (!seen.task.response?.includes(text)) notes.push(`回复里没有“${text}”`);
  }
  if (expect.maxRequests !== undefined && seen.requests > expect.maxRequests) {
    notes.push(`用了 ${seen.requests} 次请求，上限 ${expect.maxRequests}`);
  }
  if (expect.createdBot && !seen.botNames.includes(expect.createdBot)) notes.push(`没有建出助手「${expect.createdBot}」`);
  if (expect.cards && seen.cards.join('；') !== expect.cards.join('；')) {
    notes.push(`生成的确认卡是“${seen.cards.join('；') || '无'}”，应为“${expect.cards.join('；') || '无'}”`);
  }
  if (expect.routines !== undefined && seen.routines !== expect.routines) {
    notes.push(`计划有 ${seen.routines} 个，应为 ${expect.routines}`);
  }
  if (expect.children) {
    const names = seen.children.map(child => child.botSnapshot.name);
    if (seen.children.length !== expect.children.length) {
      notes.push(`交给了 ${seen.children.length} 位助手（${names.join('、') || '无'}），应为 ${expect.children.length} 位`);
    }
    expect.children.forEach((wanted, index) => {
      const child = seen.children[index];
      if (!child) return;
      const label = `第 ${index + 1} 位`;
      if (child.botSnapshot.name !== wanted.bot) notes.push(`${label}是「${child.botSnapshot.name}」，应为「${wanted.bot}」`);
      if (wanted.prompt !== undefined && child.prompt !== wanted.prompt) notes.push(`${label}的目标是“${child.prompt}”`);
      if (wanted.material !== undefined && child.sharedMaterial?.content !== wanted.material) {
        notes.push(`${label}收到的材料是“${child.sharedMaterial?.content ?? '无'}”`);
      }
      if (wanted.status && child.status !== wanted.status) notes.push(`${label}的状态是 ${child.status}`);
    });
  }
  return notes;
}

export async function runCase(evalCase: EvalCase): Promise<EvalResult> {
  const { id, title, spec } = evalCase;
  if (spec.faux) return { id, title, verdict: 'not-covered', notes: [spec.faux] };
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-eval-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);
  const get = async <T>(url: string): Promise<T> => (await server.inject({ method: 'GET', url })).json<T>();
  const post = async <T>(url: string, payload: object): Promise<T> =>
    (await server.inject({ method: 'POST', url, payload })).json<T>();
  try {
    for (const [index, bot] of (spec.bots ?? []).entries()) {
      await post('/api/bots', { ...bot, requestId: `eval-bot-${index}` });
    }
    const { bots } = await get<{ bots: BotDefinition[] }>('/api/bots');
    const target = bots.find(bot => (spec.send.to === MAIN_ASSISTANT ? bot.isMain : bot.name === spec.send.to));
    if (!target) return { id, title, verdict: 'fail', notes: [`没有叫「${spec.send.to}」的助手`] };
    const sent = await post<TaskRecord>(`/api/bots/${target.botId}/messages`, { content: spec.send.content, requestId: 'eval' });
    await app.waitForTask(sent.taskId, TASK_TIMEOUT_MS);
    const task = await get<TaskRecord>(`/api/tasks/${sent.taskId}`);
    const chat = await get<{ delegatedTasks?: TaskRecord[]; proposals?: ActionProposal[] }>(`/api/bots/${target.botId}/chat`);
    const cards = (chat.proposals ?? []).filter(card => card.taskId === task.taskId).map(card => card.summary);
    const childIds = (chat.delegatedTasks ?? []).filter(child => child.parentTaskId === task.taskId).map(child => child.taskId);
    const children = await Promise.all(childIds.map(childId => get<TaskRecord>(`/api/tasks/${childId}`)));
    const requests = [task, ...children].reduce((count, record) => count + app.store.calls(record.runId), 0);
    const after = await get<{ bots: BotDefinition[] }>('/api/bots');
    const details = await get<{ routines: unknown[] }>(`/api/bots/${target.botId}/details`);
    const notes = judge(spec.expect, {
      task, children, requests, botNames: after.bots.map(bot => bot.name), routines: details.routines.length, cards,
    });
    return { id, title, verdict: notes.length ? 'fail' : 'pass', requests, notes };
  } finally {
    await server.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const VERDICT_LABELS: Record<EvalResult['verdict'], string> = { pass: '✅ 通过', fail: '❌ 失败', 'not-covered': '— Faux 不覆盖' };

export function report(results: EvalResult[], commit: string, at: Date): string {
  const count = (verdict: EvalResult['verdict']) => results.filter(result => result.verdict === verdict).length;
  const rows = results.map(result => {
    const notes = result.notes.join('；').replace(/\|/gu, '\\|');
    return `| ${result.id} | ${result.title} | ${VERDICT_LABELS[result.verdict]} | ${result.requests ?? '—'} | ${notes} |`;
  });
  return [
    '# 评测报告（Faux）',
    '',
    `- 时间：${at.toISOString()} · 提交：\`${commit}\` · 模型：Faux（离线模拟，不代表真实模型的表现）`,
    `- 结果：通过 ${count('pass')}，失败 ${count('fail')}，Faux 不覆盖 ${count('not-covered')}`,
    '',
    '| 用例 | 场景 | 结论 | 请求 | 说明 |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

async function main() {
  // The scheduler's timers are unref'd; without this the event loop empties while a case waits for its task.
  const keepAlive = setInterval(() => undefined, TASK_TIMEOUT_MS);
  try {
    await runAll();
  } finally {
    clearInterval(keepAlive);
  }
}

async function runAll() {
  const root = dirname(fileURLToPath(import.meta.url));
  const files = (await readdir(join(root, 'cases'))).filter(file => file.endsWith('.md')).sort();
  const results: EvalResult[] = [];
  for (const file of files) {
    const evalCase = parseCase(basename(file, '.md'), await readFile(join(root, 'cases', file), 'utf8'));
    results.push(await runCase(evalCase));
  }
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  await writeFile(join(root, 'report.md'), report(results, commit, new Date()));
  for (const result of results) console.log(`${VERDICT_LABELS[result.verdict]}  ${result.id}  ${result.notes.join('；')}`);
  if (results.some(result => result.verdict === 'fail')) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
