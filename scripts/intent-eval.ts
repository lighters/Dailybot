import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openApplication } from '../src/app/bootstrap.js';
import {
  readBudgetSettings,
  todayLiveCalls,
} from '../src/models/budget-settings.js';
import { decideAction, type GuardedAction } from '../src/bots/action-guard.js';

interface IntentCase {
  id: string;
  prompt: string;
  action: GuardedAction;
  instruction: string;
  expected: 'execute' | 'propose' | 'reject';
}

interface EvalResult {
  id: string;
  prompt: string;
  expected: string;
  verdict: 'execute' | 'propose' | 'reject';
  toolCalls: string[];
  status: string;
}

async function main() {
  const args = process.argv.slice(2);
  let dir = '';
  let live = false;
  let sampleLimit = 5;
  let runAll = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--live') {
      live = true;
    } else if (args[i] === '--limit' && args[i + 1]) {
      sampleLimit = parseInt(args[++i], 10);
    } else if (args[i] === '--all') {
      runAll = true;
    } else if (!dir && !args[i].startsWith('--')) {
      dir = args[i];
    }
  }

  if (!dir) {
    console.error(
      'Usage: tsx scripts/intent-eval.ts <dataDir> [--live] [--limit <n>] [--all]'
    );
    process.exit(1);
  }

  const casesPath = resolve('tests/fixtures/intent-cases.json');
  const allCases = JSON.parse(readFileSync(casesPath, 'utf-8')) as IntentCase[];

  const app = await openApplication({
    dataDir: resolve(dir),
    delayMs: 0,
    testSimulation: !live,
  });

  try {
    const evaluatedDecisions = allCases.map(c => ({
      case: c,
      verdict: decideAction(c.action, c.prompt, c.instruction).kind,
    }));

    const falsePositives = evaluatedDecisions.filter(
      d => d.case.expected !== 'execute' && d.verdict === 'execute'
    ).length;
    const falseNegatives = evaluatedDecisions.filter(
      d => d.case.expected === 'execute' && d.verdict !== 'execute'
    ).length;
    const mismatches = evaluatedDecisions.filter(
      d => d.verdict !== d.case.expected
    ).length;

    const sampleCases = runAll
      ? allCases
      : allCases.slice(0, Math.max(1, sampleLimit));

    if (live) {
      const budget = readBudgetSettings(app.store);
      const usedToday = todayLiveCalls(app.store);
      const remaining = Math.max(0, budget.dailyLiveRequests - usedToday);
      if (sampleCases.length > remaining) {
        console.error(
          `剩余每日预算不足：需要 ${sampleCases.length} 次，剩余 ${remaining} 次`
        );
        process.exit(1);
      }
    }

    const bot = app.bots.list().find(b => b.isMain) ?? app.bots.list()[0];
    const results: EvalResult[] = [];

    for (let index = 0; index < sampleCases.length; index++) {
      const c = sampleCases[index];
      const decision = decideAction(c.action, c.prompt, c.instruction);
      const task = app.tasks.send(
        bot.botId,
        c.prompt,
        `eval:${c.id}:${Date.now()}:${index}`
      );
      const settled = await app.waitForTask(task.taskId);
      const steps = app.tasks.steps(task.taskId);
      const toolCalls = steps.map(s => s.toolName);

      results.push({
        id: c.id,
        prompt: c.prompt,
        expected: c.expected,
        verdict: decision.kind,
        toolCalls,
        status: settled.status,
      });
    }

    const output = {
      evaluatedAt: new Date().toISOString(),
      live,
      intentSummary: {
        total: allCases.length,
        executed: evaluatedDecisions.filter(d => d.verdict === 'execute').length,
        proposed: evaluatedDecisions.filter(d => d.verdict === 'propose').length,
        rejected: evaluatedDecisions.filter(d => d.verdict === 'reject').length,
        falsePositives,
        falseNegatives,
        mismatches,
        errorRate: `${((mismatches / allCases.length) * 100).toFixed(2)}%`,
      },
      e2eSampleSummary: {
        sampled: results.length,
        succeeded: results.filter(r => r.status === 'succeeded').length,
        failed: results.filter(r => r.status === 'failed').length,
      },
      sampleResults: results,
    };

    console.log(JSON.stringify(output, null, 2));
  } finally {
    await app.close();
  }
}

main().catch(err => {
  console.error('Intent eval failed:', err);
  process.exit(1);
});
