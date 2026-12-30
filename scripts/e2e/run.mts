import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, readFileSync, rmSync, statSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { instanceId } from '../../src/app/health.js';

// Runs e2e scripts the way scripts/e2e/README.md says, each on its own fresh isolated host, so a wrong argument or a
// shared host cannot make a script fail (2026-10-27; three usage mistakes in a week, see lessons-learned.md).
// Usage: pnpm e2e <script.mjs>... (or --all) — needs `pnpm build` and DAILYBOT_E2E_PLAYWRIGHT from pw-local (README.md).
// Prints one line per script with its exit code; a failed run keeps its directory (data, out/, logs) to look at, a
// passing one is removed unless --keep is given. Exits 1 when any script failed.
type Recipe = {
  /** Seeds run after seed.mts, in order; the last one's JSON is the script's first argument. */
  seeds?: string[];
  /** The script takes only the output directory. */
  outOnly?: true;
  /** Runs e2e-ia first (scripts that need the group it makes). */
  afterIa?: true;
  /** The script reads the host's data directory (DAILYBOT_E2E_DATA_DIR). */
  dataDir?: true;
  /** Hosted by slow-host.mts with these arguments instead of the built server. */
  slow?: string[];
  /** Starts the host on an empty data directory without running seed.mts. */
  noSeed?: true;
  /** A fixture host that still uses the real product routes and runtime. */
  host?: string;
  /** The scenario owns its synthetic component server and browser. */
  selfHosted?: true;
  /** Starts the normal production host without the explicit Faux test flag. */
  production?: true;
};

const RECIPES: Record<string, Recipe> = {
  // Two goals, so its 目标 rule opens a goal's page too.
  'e2e-chat-density.mjs': { seeds: ['seed-chat-density.mts'] },
  'e2e-return-inbox.mjs': { seeds: ['seed-return-inbox.mts'] },
  'e2e-workspace-return.mjs': { seeds: ['seed-pending.mts'] },
  'e2e-workspace-controls.mjs': { outOnly: true, noSeed: true },
  'e2e-form-styles.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-workspace-visual.mjs': { outOnly: true, noSeed: true, production: true },
  'e2e-workspace-native.mjs': { outOnly: true },
  'e2e-market-native.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts', dataDir: true },
  'e2e-workspace-models.mjs': { outOnly: true, noSeed: true, host: 'connect-model-host.mts' },
  'e2e-public-release-ui.mjs': { selfHosted: true, noSeed: true, outOnly: true },
  'e2e-ui-sdk-settings.mjs': { selfHosted: true, noSeed: true, outOnly: true },
  'e2e-appearance.mjs': { noSeed: true, outOnly: true, production: true },
  'e2e-first-run.mjs': { noSeed: true, outOnly: true, production: true },
  'e2e-onboarding.mjs': { outOnly: true, noSeed: true, host: 'connect-model-host.mts' },
  'e2e-market-start.mjs': { outOnly: true, noSeed: true, production: true },
  'e2e-market-touch.mjs': { outOnly: true, noSeed: true, production: true },
  'e2e-web-assets.mjs': { outOnly: true, noSeed: true, production: true },
  'e2e-plugin-market.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts', dataDir: true },
  'e2e-meeting-evidence.mjs': { outOnly: true, noSeed: true, host: 'meeting-host.mts' },
  'e2e-app-tools.mjs': { outOnly: true, noSeed: true, host: 'app-tools-host.mts' },
  'e2e-app-sources.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts' },
  'e2e-plan-source.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts' },
  'e2e-issue-watch.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts' },
  'e2e-issue-recovery.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts', dataDir: true },
  'e2e-read-check.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts' },
  'e2e-guided-task.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts' },
  'e2e-work-links.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts', dataDir: true },
  'e2e-work-material.mjs': { outOnly: true, noSeed: true, host: 'market-host.mts' },
  'e2e-skill-editor.mjs': { noSeed: true, outOnly: true },
  'e2e-chat-lost-response.mjs': {},
  'e2e-steer.mjs': { host: 'interactive-host.mts' },
  'e2e-group-lost-send.mjs': {},
  'e2e-enterprise.mjs': { outOnly: true, noSeed: true, host: 'enterprise-host.mts' },
  'e2e-workspace-layout.mjs': { slow: ['20000'] },
  'e2e-ia.mjs': { seeds: ['seed-goals.mts'], outOnly: true },
  'e2e-assistant-scale.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-presence.mjs': { outOnly: true, slow: ['20000'] },
  'e2e-pages.mjs': { seeds: ['seed-pages.mts'] },
  'e2e-page-parity.mjs': { noSeed: true, seeds: ['seed-page-parity.mts'] },
  'e2e-magpie.mjs': { outOnly: true, noSeed: true, host: 'magpie-host.mts' },
  'e2e-connect-model.mjs': { outOnly: true, noSeed: true, host: 'connect-model-host.mts' },
  'e2e-connect-dialog-state.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-sweep.mjs': { slow: ['1500', '3'] },
  'e2e-profile-proposal.mjs': { seeds: ['seed-profile-proposal.mts'] },
  'e2e-skill-draft.mjs': { seeds: ['seed-skill-draft.mts'] },
  'e2e-adopt-skill.mjs': { noSeed: true, seeds: ['seed-adopt-skill.mts'] },
  'e2e-library-draft.mjs': { seeds: ['seed-library-draft.mts'] },
  'e2e-pending.mjs': { seeds: ['seed-pending.mts'] },
  'e2e-pending-group.mjs': { seeds: ['seed-group-question.mts'], dataDir: true },
  'e2e-open-older.mjs': { seeds: ['seed-older-card.mts'] },
  'e2e-shared-memory.mjs': { outOnly: true },
  'e2e-memory.mjs': {},
  'e2e-memory-editor.mjs': {},
  'e2e-phone-first-tap.mjs': {},
  'e2e-inbox-read.mjs': { selfHosted: true, noSeed: true, outOnly: true },
  'e2e-results-read.mjs': { noSeed: true, seeds: ['seed-results-read.mts'] },
  'e2e-results.mjs': {},
  'e2e-memory-when.mjs': {},
  'e2e-memory-retry.mjs': {},
  'e2e-skills.mjs': {},
  'e2e-skill-history.mjs': { outOnly: true, noSeed: true },
  'e2e-routine-run-now.mjs': {},
  'e2e-routine-failures.mjs': { noSeed: true, seeds: ['seed-routine-failures.mts'] },
  'e2e-delegation-queue.mjs': { noSeed: true, seeds: ['seed-delegation-queue.mts'] },
  'e2e-helper-progress.mjs': { noSeed: true, outOnly: true, host: 'helper-progress-host.mts' },
  'e2e-routine-delete.mjs': {},
  'e2e-menu-keyboard.mjs': {},
  'e2e-dialog-focus.mjs': {},
  'e2e-multi-delegation.mjs': {},
  'e2e-message-actions.mjs': {},
  'e2e-avatar-menu.mjs': {},
  'e2e-routine-preview.mjs': { outOnly: true },
  'e2e-shortcuts.mjs': { outOnly: true },
  'e2e-error-host.mjs': { noSeed: true, seeds: ['seed-error-host.mts'] },
  'e2e-global-lists.mjs': { outOnly: true, noSeed: true },
  'e2e-global-lists-strict.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-global-status.mjs': { outOnly: true, noSeed: true, host: 'connect-model-host.mts' },
  'e2e-botdetails-read.mjs': { noSeed: true, seeds: ['seed-botdetails-read.mts'] },
  'e2e-botdetails-read-ui.mjs': { noSeed: true, seeds: ['seed-botdetails-read.mts'] },
  'e2e-chat-steps.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-bot-context.mjs': { outOnly: true, noSeed: true },
  'e2e-bot-context-strict.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-bot-context-lookup-404.mjs': { outOnly: true, noSeed: true },
  'e2e-group-attachment-ack.mjs': { outOnly: true, noSeed: true },
  'e2e-group-read.mjs': { outOnly: true, noSeed: true },
  'e2e-group-read-ui.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-group-results.mjs': { afterIa: true },
  'e2e-group-rework.mjs': { afterIa: true },
  'e2e-group-mention-echo.mjs': { afterIa: true },
  'e2e-group-attach.mjs': { afterIa: true },
  'e2e-group-question.mjs': { seeds: ['seed-group-question.mts'], afterIa: true },
  'e2e-group-quote-recall.mjs': {},
  'e2e-handoff-card.mjs': { seeds: ['seed-handoff-card.mts'] },
  'e2e-card-expiry-setting.mjs': { outOnly: true },
  'e2e-digest.mjs': { seeds: ['seed-digest.mts'] },
  'e2e-goals.mjs': { seeds: ['seed-goals.mts'] },
  'e2e-goal-owner-layout.mjs': { noSeed: true, seeds: ['seed-goal-owner-layout.mts'] },
  'e2e-goal-receipts.mjs': { noSeed: true, seeds: ['seed-goal-receipts.mts'] },
  'e2e-goal-hold.mjs': { seeds: ['seed-goals.mts'] },
  'e2e-goal-plan-status.mjs': { host: 'goal-plan-status-host.mts', noSeed: true, outOnly: true },
  'e2e-goal-plan-status-ui.mjs': { selfHosted: true, noSeed: true, outOnly: true },
  'e2e-goal-action-feedback.mjs': { selfHosted: true, noSeed: true, outOnly: true },
  'e2e-goal-journey.mjs': { selfHosted: true, noSeed: true, outOnly: true },
  'e2e-goal-pending-ui.mjs': { selfHosted: true, noSeed: true, outOnly: true },
  'e2e-goal-progress.mjs': { seeds: ['seed-goal-progress.mts'] },
  'e2e-goal-deliveries.mjs': { noSeed: true, seeds: ['seed-goal-deliveries.mts'] },
  'e2e-draft-materials.mjs': { noSeed: true, seeds: ['seed-goal-deliveries.mts'] },
  'e2e-result-periods.mjs': { noSeed: true, seeds: ['seed-goal-deliveries.mts'] },
  'e2e-goal-active.mjs': { noSeed: true, seeds: ['seed-goal-active.mts'], slow: ['18000'] },
  'e2e-goal-progress-ui.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-responsibility.mjs': { seeds: ['seed-responsibility.mts'] },
  'e2e-recovery-retry.mjs': { outOnly: true, noSeed: true, host: 'recovery-retry-host.mts' },
  'e2e-persistent-chain.mjs': { seeds: ['seed-skill-draft.mts', 'seed-goals.mts'] },
  'e2e-result-reuse.mjs': { noSeed: true, seeds: ['seed-weekly-review.mts'] },
  'e2e-routine-delivery.mjs': { noSeed: true, seeds: ['seed-weekly-review.mts'] },
  'e2e-routine-goal.mjs': { noSeed: true, seeds: ['seed-weekly-review.mts'] },
  'e2e-goal-plan.mjs': { noSeed: true, seeds: ['seed-weekly-review.mts'] },
  'e2e.mjs': {},
  'e2e-routine.mjs': {},
  'e2e-unbind.mjs': {},
  'e2e-result-library.mjs': {},
  'e2e-results-workspace.mjs': { noSeed: true, outOnly: true, selfHosted: true },
  'e2e-results-saved.mjs': { noSeed: true, outOnly: true, selfHosted: true },
  'e2e-attach.mjs': {},
  'e2e-docs.mjs': {},
  'e2e-select.mjs': {},
  'e2e-questions.mjs': { noSeed: true, seeds: ['seed-questions.mts'] },
  'e2e-rail.mjs': { outOnly: true },
  'e2e-focus-new-controls.mjs': {},
  'e2e-resend.mjs': {},
  'e2e-idle-requests.mjs': { outOnly: true },
  'e2e-inbox.mjs': { noSeed: true, seeds: ['seed-inbox.mts'] },
  'e2e-inbox-detail.mjs': {},
  'e2e-inbox-upcoming.mjs': {},
  'e2e-edit-before-send.mjs': { noSeed: true, outOnly: true, dataDir: true, host: 'connector-edit-host.mts' },
  'e2e-mail-plan-chat.mjs': { seeds: ['seed-mail-trigger.mts'] },
  'e2e-mail-trigger.mjs': { noSeed: true, seeds: ['seed-mail-trigger.mts'], outOnly: true },
  'e2e-permissions.mjs': { noSeed: true, seeds: ['seed-permissions.mts'] },
  'e2e-pending-disconnect.mjs': { noSeed: true, seeds: ['seed-pending-disconnect.mts'], outOnly: true },
  'e2e-grant-by-link.mjs': { noSeed: true, outOnly: true },
  'e2e-search-problem.mjs': { noSeed: true, outOnly: true, host: 'search-settings-host.mts' },
  'e2e-search-settings.mjs': { noSeed: true, outOnly: true, host: 'search-settings-host.mts' },
  'e2e-qr-login.mjs': { dataDir: true, host: 'wecom-setup-host.mts' },
  'e2e-group-reference.mjs': { noSeed: true, outOnly: true, selfHosted: true },
  'e2e-group-reliability.mjs': { noSeed: true, outOnly: true, dataDir: true },
  'e2e-group-command.mjs': { dataDir: true },
  'e2e-rich-copy.mjs': { noSeed: true, outOnly: true, selfHosted: true },
  'e2e-notifications.mjs': { noSeed: true, outOnly: true },
  'e2e-routine-runs.mjs': {},
};
// Parallel worktrees each need their own host port.
const PORT = process.env.DAILYBOT_E2E_PORT ?? '4391';
const BASE = `http://127.0.0.1:${PORT}`;
const HOST_READY_MS = 10_000;
const HOST_READY_WAIT_MS = 250;
const READ_TIMEOUT_MS = 1000;
const DEFAULT_SCENARIO_TIMEOUT_MS = 300_000;
const MIN_SCENARIO_TIMEOUT_MS = 1000;
const STOP_TERM_MS = 5000;
const STOP_KILL_MS = 1000;
const STOP_POLL_MS = 25;
const SEED_TAIL_BYTES = 64 * 1024;
const TIMEOUT_EXIT = 124;
const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 } as const;
type StopSignal = keyof typeof SIGNAL_EXIT;
type OwnedChild = {
  process: ChildProcess;
  grouped: boolean;
  finished: boolean;
  done: Promise<number>;
  stopping?: Promise<void>;
};
const children = new Set<OwnedChild>();
const cancellation = new AbortController();
let interrupted: StopSignal | undefined;
let signalCleanup: Promise<void> | undefined;
let cleanupFailed = false;
const delay = (ms: number) => new Promise<void>(accept => setTimeout(accept, ms));

function scenarioTimeout(): number {
  const input = process.env.DAILYBOT_E2E_TIMEOUT_MS;
  const value = input === undefined ? DEFAULT_SCENARIO_TIMEOUT_MS : Number(input);
  if (!Number.isInteger(value) || value < MIN_SCENARIO_TIMEOUT_MS || value > DEFAULT_SCENARIO_TIMEOUT_MS) {
    throw new Error(`DAILYBOT_E2E_TIMEOUT_MS 必须为 ${MIN_SCENARIO_TIMEOUT_MS} 到 ${DEFAULT_SCENARIO_TIMEOUT_MS} 毫秒`);
  }
  return value;
}

function isolatedEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env, DAILYBOT_E2E_BASE: BASE, DAILYBOT_BIND_HOST: '127.0.0.1', DAILYBOT_SEARCH_PROVIDER: 'faux',
  };
  for (const name of [
    'DAILYBOT_FREE_GATEWAY_URL', 'DAILYBOT_ENTERPRISE_GATEWAY_URL', 'DAILYBOT_E2E_ENTERPRISE_FIXED', 'DAILYBOT_ALLOWED_HOSTS',
  ]) delete env[name];
  return env;
}

function start(args: string[], env: NodeJS.ProcessEnv, outFile: string, stdoutFile?: string): OwnedChild {
  const fd = openSync(outFile, 'w');
  const stdout = stdoutFile ? openSync(stdoutFile, 'w') : fd;
  const grouped = process.platform !== 'win32';
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, args, { env, detached: grouped, stdio: ['ignore', stdout, fd] });
  } finally {
    if (stdout !== fd) closeSync(stdout);
    closeSync(fd);
  }
  const owned: OwnedChild = { process: child, grouped, finished: false, done: Promise.resolve(1) };
  owned.done = new Promise<number>(accept => {
    child.once('error', error => {
      appendFileSync(outFile, `${error.message}\n`);
      owned.finished = true;
      accept(1);
    });
    child.once('exit', (code, signal) => {
      owned.finished = true;
      accept(code ?? (signal === 'SIGINT' || signal === 'SIGTERM' ? SIGNAL_EXIT[signal] : 1));
    });
  });
  children.add(owned);
  return owned;
}

function alive(owned: OwnedChild): boolean {
  if (!owned.process.pid || (!owned.grouped && owned.finished)) return false;
  try {
    process.kill(owned.grouped ? -owned.process.pid : owned.process.pid, 0);
    return true;
  } catch (error) {
    // Permission failures do not prove exit; retain the owned target and report a bounded cleanup failure.
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

function signal(owned: OwnedChild, value: NodeJS.Signals) {
  if (!owned.process.pid) return;
  try {
    // This group was created by start(); never discover or terminate a process by port or executable name.
    if (owned.grouped) process.kill(-owned.process.pid, value);
    else owned.process.kill(value);
  } catch { /* The bounded liveness check below reports targets that could not be signalled. */ }
}

async function waitStopped(owned: OwnedChild, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (alive(owned) && Date.now() < deadline) await delay(STOP_POLL_MS);
}

function stop(owned: OwnedChild): Promise<void> {
  owned.stopping ??= (async () => {
    if (alive(owned)) {
      signal(owned, 'SIGTERM');
      await waitStopped(owned, STOP_TERM_MS);
      if (alive(owned)) {
        signal(owned, 'SIGKILL');
        await waitStopped(owned, STOP_KILL_MS);
      }
    }
    if (alive(owned)) {
      cleanupFailed = true;
      console.error('E2E 自身子进程未在终止期限内退出；已保留证据，请按归属检查。');
    }
    children.delete(owned);
  })();
  return owned.stopping;
}

for (const value of ['SIGINT', 'SIGTERM'] as const) process.on(value, () => {
  if (interrupted) return;
  interrupted = value;
  cancellation.abort();
  signalCleanup = Promise.all([...children].map(stop)).then(() => undefined);
});

async function node(args: string[], env: NodeJS.ProcessEnv, outFile: string, stdoutFile?: string): Promise<number> {
  if (interrupted) return SIGNAL_EXIT[interrupted];
  const timeout = scenarioTimeout();
  const owned = start(args, env, outFile, stdoutFile);
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled: () => void = () => {};
  const deadline = new Promise<number>(accept => {
    timer = setTimeout(() => {
      timedOut = true;
      void stop(owned).then(() => accept(TIMEOUT_EXIT));
    }, timeout);
    cancelled = () => { void stop(owned).then(() => accept(interrupted ? SIGNAL_EXIT[interrupted] : 1)); };
    cancellation.signal.addEventListener('abort', cancelled, { once: true });
  });
  try {
    const code = await Promise.race([owned.done, deadline]);
    return timedOut ? TIMEOUT_EXIT : code;
  } finally {
    clearTimeout(timer);
    cancellation.signal.removeEventListener('abort', cancelled);
    await stop(owned);
  }
}

async function portFree(): Promise<boolean> {
  const port = Number(PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  const probe = createServer();
  return new Promise<boolean>(accept => {
    probe.once('error', () => accept(false));
    probe.listen(port, '127.0.0.1', () => probe.close(error => accept(!error)));
  });
}

async function ready(host: OwnedChild, dataDir: string): Promise<boolean> {
  const deadline = Date.now() + HOST_READY_MS;
  while (Date.now() < deadline && !interrupted && !host.finished) {
    try {
      const [healthResponse, statusResponse] = await Promise.all([
        fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) }),
        fetch(`${BASE}/api/status`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) }),
      ]);
      if (healthResponse.ok && statusResponse.ok) {
        const health: unknown = await healthResponse.json();
        const status: unknown = await statusResponse.json();
        const owned = typeof health === 'object' && health !== null && 'instance' in health
          && health.instance === instanceId(dataDir);
        const expected = typeof status === 'object' && status !== null && 'environment' in status
          && status.environment === basename(dataDir);
        // A responding wrong host is a failure, never a target for seed/IA/scene writes.
        return owned && expected && !host.finished && !interrupted;
      }
    } catch {
      // Not listening yet.
    }
    await Promise.race([delay(HOST_READY_WAIT_MS), host.done]);
  }
  return false;
}

function seedResult(path: string): string {
  const size = statSync(path).size;
  const bytes = Buffer.alloc(Math.min(size, SEED_TAIL_BYTES));
  const fd = openSync(path, 'r');
  try { readSync(fd, bytes, 0, bytes.length, size - bytes.length); }
  finally { closeSync(fd); }
  return bytes.toString('utf8').trim().split('\n').at(-1) ?? '';
}

async function run(script: string): Promise<{ code: number; dir: string }> {
  const recipe = RECIPES[script];
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-e2e-'));
  const out = join(dir, 'out');
  const env = isolatedEnvironment();
  if (!recipe) return { code: 2, dir };
  mkdirSync(out);
  if (interrupted) return { code: SIGNAL_EXIT[interrupted], dir };
  if (!recipe.selfHosted && !await portFree()) return { code: 3, dir };
  let seed = '';
  const seedFiles = recipe.noSeed ? (recipe.seeds ?? []) : ['seed.mts', ...(recipe.seeds ?? [])];
  for (const file of seedFiles) {
    const stdout = join(dir, `${file}.stdout.log`);
    const code = await node(['--import', 'tsx', join('scripts/e2e', file), dir], env, join(dir, `${file}.stderr.log`), stdout);
    if (code !== 0) return { code, dir };
    seed = seedResult(stdout);
  }
  if (recipe.selfHosted) {
    return { code: await node([join('scripts/e2e', script), out], env, join(dir, `${script}.log`)), dir };
  }
  if (interrupted) return { code: SIGNAL_EXIT[interrupted], dir };
  const hostArgs = recipe.host
    ? ['--import', 'tsx', join('scripts/e2e', recipe.host), dir]
    : recipe.slow
      ? ['--import', 'tsx', 'scripts/e2e/slow-host.mts', dir, ...recipe.slow]
      : ['dist/server/app/server.js', ...(recipe.production ? [] : ['--test-simulation'])];
  const host = start(hostArgs, { ...env, DAILYBOT_DATA_DIR: dir, DAILYBOT_PORT: PORT }, join(dir, 'host.log'));
  try {
    const dataDir = recipe.host === 'enterprise-host.mts' ? join(dir, 'product') : dir;
    if (!await ready(host, dataDir)) return { code: interrupted ? SIGNAL_EXIT[interrupted] : 3, dir };
    if (recipe.afterIa) {
      const code = await node(['scripts/e2e/e2e-ia.mjs', out], env, join(dir, 'e2e-ia.log'));
      if (code !== 0) return { code, dir };
    }
    const scriptEnv = recipe.dataDir ? { ...env, DAILYBOT_E2E_DATA_DIR: dir } : env;
    const args = recipe.outOnly ? [out] : [seed, out];
    return { code: await node([join('scripts/e2e', script), ...args], scriptEnv, join(dir, `${script}.log`)), dir };
  } finally {
    await stop(host);
  }
}

// The scripts check the built app, so a build of another commit, or older than the sources, checks the wrong code
// (2026-10-27: a build left from another branch made a passing change look broken).
const SOURCES = ['src', 'web/src'];
function staleBuild(): string | undefined {
  let info: { commit?: string; builtAt?: string };
  try {
    info = JSON.parse(readFileSync('dist/build-info.json', 'utf8'));
  } catch {
    return '没有找到构建，先运行 pnpm build';
  }
  // Commits that change only documents or scripts after the build leave it current.
  const changed = spawnSync('git', ['diff', '--quiet', info.commit ?? '', 'HEAD', '--', ...SOURCES]).status !== 0;
  if (changed) return `构建来自 ${info.commit?.slice(0, 7)}，之后源代码有改动，先运行 pnpm build`;
  const builtAt = Date.parse(info.builtAt ?? '');
  const newer = SOURCES.flatMap(dir => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(file => join(dir, file)))
    .find(file => statSync(file).mtimeMs > builtAt);
  return newer ? `${newer} 比构建新，先运行 pnpm build` : undefined;
}

const keep = process.argv.includes('--keep');
// --all runs every script with a recipe, in the table's order: the full interface regression before a release.
const scripts = process.argv.includes('--all')
  ? Object.keys(RECIPES)
  : process.argv.slice(2).filter(arg => arg !== '--keep');
if (!scripts.length) {
  console.error(`用法：pnpm e2e <脚本>...；已知脚本：${Object.keys(RECIPES).join('、')}`);
  process.exit(2);
}
const stale = staleBuild();
if (stale) {
  console.error(stale);
  process.exit(2);
}
let failed = false;
for (const script of scripts) {
  const { code, dir } = await run(script);
  // 2: no recipe here (see README.md); 3: the host did not start.
  const kept = code !== 0 || keep || Boolean(interrupted) || cleanupFailed;
  if (!kept) rmSync(dir, { recursive: true, force: true });
  console.log(`${code === 0 ? '✓' : '✗'} ${script} 退出码 ${code}${kept ? ` · ${dir}` : ''}`);
  failed ||= code !== 0 || cleanupFailed;
  if (interrupted || cleanupFailed) break;
}
await signalCleanup;
process.exit(interrupted ? SIGNAL_EXIT[interrupted] : failed || cleanupFailed ? 1 : 0);
