import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
};

const RECIPES: Record<string, Recipe> = {
  // Two goals, so its 目标 rule opens a goal's page too.
  'e2e-chat-density.mjs': { seeds: ['seed-chat-density.mts'] },
  'e2e-return-inbox.mjs': { seeds: ['seed-return-inbox.mts'] },
  'e2e-workspace-return.mjs': { seeds: ['seed-pending.mts'] },
  'e2e-workspace-controls.mjs': { outOnly: true, noSeed: true },
  'e2e-form-styles.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-workspace-visual.mjs': { outOnly: true, noSeed: true },
  'e2e-workspace-native.mjs': { outOnly: true },
  'e2e-workspace-models.mjs': { outOnly: true, noSeed: true, host: 'connect-model-host.mts' },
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
  'e2e-library-draft.mjs': { seeds: ['seed-library-draft.mts'] },
  'e2e-pending.mjs': { seeds: ['seed-pending.mts'] },
  'e2e-pending-group.mjs': { seeds: ['seed-group-question.mts'], dataDir: true },
  'e2e-open-older.mjs': { seeds: ['seed-older-card.mts'] },
  'e2e-shared-memory.mjs': { outOnly: true },
  'e2e-memory.mjs': {},
  'e2e-phone-first-tap.mjs': {},
  'e2e-results.mjs': {},
  'e2e-memory-when.mjs': {},
  'e2e-memory-retry.mjs': {},
  'e2e-skills.mjs': {},
  'e2e-routine-run-now.mjs': {},
  'e2e-menu-keyboard.mjs': {},
  'e2e-dialog-focus.mjs': {},
  'e2e-multi-delegation.mjs': {},
  'e2e-message-actions.mjs': {},
  'e2e-avatar-menu.mjs': {},
  'e2e-routine-preview.mjs': { outOnly: true },
  'e2e-shortcuts.mjs': { outOnly: true },
  'e2e-group-attachment-ack.mjs': { outOnly: true, noSeed: true },
  'e2e-group-read.mjs': { outOnly: true, noSeed: true },
  'e2e-group-read-ui.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-group-results.mjs': { afterIa: true },
  'e2e-group-rework.mjs': { afterIa: true },
  'e2e-group-mention-echo.mjs': { afterIa: true },
  'e2e-group-attach.mjs': { afterIa: true },
  'e2e-group-question.mjs': { seeds: ['seed-group-question.mts'], afterIa: true },
  'e2e-handoff-card.mjs': { seeds: ['seed-handoff-card.mts'] },
  'e2e-card-expiry-setting.mjs': { outOnly: true },
  'e2e-digest.mjs': { seeds: ['seed-digest.mts'] },
  'e2e-goals.mjs': { seeds: ['seed-goals.mts'] },
  'e2e-goal-hold.mjs': { seeds: ['seed-goals.mts'] },
  'e2e-goal-progress.mjs': { seeds: ['seed-goal-progress.mts'] },
  'e2e-goal-progress-ui.mjs': { outOnly: true, noSeed: true, selfHosted: true },
  'e2e-responsibility.mjs': { seeds: ['seed-responsibility.mts'] },
  'e2e-recovery-retry.mjs': { outOnly: true, noSeed: true, host: 'recovery-retry-host.mts' },
  'e2e-persistent-chain.mjs': { seeds: ['seed-skill-draft.mts', 'seed-goals.mts'] },
};
// Parallel worktrees each need their own host port.
const PORT = process.env.DAILYBOT_E2E_PORT ?? '4391';
const BASE = `http://127.0.0.1:${PORT}`;
const HOST_READY_TRIES = 40;
const HOST_READY_WAIT_MS = 250;

function node(args: string[], env: NodeJS.ProcessEnv, outFile?: string): number {
  const result = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
  if (outFile) writeFileSync(outFile, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  return result.status ?? 1;
}

async function ready(): Promise<boolean> {
  for (let i = 0; i < HOST_READY_TRIES; i++) {
    try {
      if ((await fetch(`${BASE}/api/bots`)).ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise(resolve => setTimeout(resolve, HOST_READY_WAIT_MS));
  }
  return false;
}

async function stop(host: ChildProcess) {
  // A host that crashed while starting (code 3) has already sent its exit event; waiting for another never ends.
  if (host.exitCode !== null || host.signalCode !== null) return;
  host.kill();
  await new Promise(resolve => host.once('exit', resolve));
}

async function run(script: string): Promise<{ code: number; dir: string }> {
  const recipe = RECIPES[script];
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-e2e-'));
  const out = join(dir, 'out');
  const env = { ...process.env, DAILYBOT_E2E_BASE: BASE };
  if (!recipe) return { code: 2, dir };
  mkdirSync(out);
  let seed = '';
  const seedFiles = recipe.noSeed ? (recipe.seeds ?? []) : ['seed.mts', ...(recipe.seeds ?? [])];
  for (const file of seedFiles) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', join('scripts/e2e', file), dir], { env, encoding: 'utf8' });
    if (result.status !== 0) return { code: result.status ?? 1, dir };
    seed = result.stdout.trim().split('\n').at(-1) ?? '';
  }
  if (recipe.selfHosted) {
    return { code: node([join('scripts/e2e', script), out], env, join(dir, `${script}.log`)), dir };
  }
  const hostArgs = recipe.host
    ? ['--import', 'tsx', join('scripts/e2e', recipe.host), dir]
    : recipe.slow
      ? ['--import', 'tsx', 'scripts/e2e/slow-host.mts', dir, ...recipe.slow]
      : ['dist/server/app/server.js'];
  const host = spawn(process.execPath, hostArgs, { env: { ...env, DAILYBOT_DATA_DIR: dir, DAILYBOT_PORT: PORT }, stdio: 'ignore' });
  try {
    if (!(await ready())) return { code: 3, dir };
    if (recipe.afterIa) node(['scripts/e2e/e2e-ia.mjs', out], env, join(dir, 'e2e-ia.log'));
    const scriptEnv = recipe.dataDir ? { ...env, DAILYBOT_E2E_DATA_DIR: dir } : env;
    const args = recipe.outOnly ? [out] : [seed, out];
    return { code: node([join('scripts/e2e', script), ...args], scriptEnv, join(dir, `${script}.log`)), dir };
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
  const kept = code !== 0 || keep;
  if (!kept) rmSync(dir, { recursive: true, force: true });
  console.log(`${code === 0 ? '✓' : '✗'} ${script} 退出码 ${code}${kept ? ` · ${dir}` : ''}`);
  failed ||= code !== 0;
}
process.exit(failed ? 1 : 0);
