import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { openWorkApplication } from '../src/app/work-application.js';
import type { MeetingExtraction } from '../src/contracts/work.js';

// Uses only an isolated directory and labelled synthetic notes. Existing .dailybot is never opened.
const destination = process.argv[2];
const output = destination ? resolve(destination) : await mkdtemp(join(tmpdir(), 'dailybot-work-demo-'));
if (destination) { await mkdir(dirname(output), { recursive: true }); await mkdir(output, { recursive: false }); }
const sourceDir = join(output, 'source'); await mkdir(sourceDir);
await writeFile(join(sourceDir, 'meeting-notes.txt'), '【合成验收资料】\n会议决定：评估本地资料权限。\n行动项：整理权限方案。\n资料未提供责任人和期限。\n', 'utf8');
const app = await openWorkApplication({ dataDir: join(output, 'data'), delayMs: 10, testSimulation: true });
try {
  const main = app.base.bots.list().find(bot => bot.isMain)!;
  const bots = ['来源核对', '行动核对'].map((name, i) => app.base.bots.create({ name, purpose: i === 0 ? '核对合成来源' : '核对行动项缺失字段' }, `demo-${i}`).bot);
  app.registerSource({ sourceId: 'synthetic-notes', projectId: 'demo', root: sourceDir });
  for (const bot of [main, ...bots]) app.grantSource({ grantId: `demo-grant-${bot.botId}`, botId: bot.botId, projectId: 'demo', sourceIds: ['synthetic-notes'], expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  const run = app.createRun({ runId: 'demo-meeting', originBotId: main.botId, projectId: 'demo', objective: '合成资料协作与成果验收' });
  const context = app.context(run.runId, main.botId, [`demo-grant-${main.botId}`]);
  app.registerInvocation('demo-read', context);
  const input = await app.gateway.invoke('local-files.read', { sourceId: 'synthetic-notes', relativePath: 'meeting-notes.txt' }, 'demo-read');
  const summary = await app.delegations.executeMany(bots.map((bot, i) => app.delegationRequest({ delegationId: `demo-child-${i}`, parentRunId: run.runId, botId: bot.botId, objective: bot.purpose, evidenceRefs: input.evidenceRefs, grantRefs: [`demo-grant-${bot.botId}`] })));
  const provided: MeetingExtraction = { title: 'Dailybot 并行模块验收（合成资料）', timezone: 'Asia/Shanghai',
    summary: [{ text: '评估本地资料权限', kind: 'fact', evidenceRefs: input.evidenceRefs }],
    actions: [{ text: '整理权限方案', owner: null, dueAt: null, originalDue: null, evidenceRefs: input.evidenceRefs, uncertainties: [] }],
    conflicts: [], uncertainties: ['资料为合成验收材料', '子任务使用 Faux Provider；本成果验证提供的结构化内容，不代表真实模型生成'] };
  const artifact = await app.publishMeeting(context, provided);
  const report = { mode: 'faux-offline-acceptance', run: app.runs.run(run.runId), summary, artifact,
    evidence: input.evidenceRefs.map(id => { const { content: _content, ...record } = app.evidence.read(id, context); return record; }),
    metrics: app.base.metrics(), reservedModelRequests: app.budget.reserved(run.runId) };
  await writeFile(join(output, 'acceptance.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  await writeFile(join(output, 'meeting-result.md'), app.meetings.render(provided, context), 'utf8');
  console.log(JSON.stringify({ output, artifact: artifact.path, status: report.run.status, provider: report.metrics.provider, calls: report.metrics.modelRequests, maxConcurrentRequests: report.metrics.maxConcurrentRequests }, null, 2));
} finally { await app.close(); }
