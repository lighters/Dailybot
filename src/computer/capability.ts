import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, normalize, resolve } from 'node:path';
import { AppError, type TaskRecord } from '../contracts/domain.js';
import { unavailable } from '../evidence/service.js';
import type { ProductStore } from '../storage/product-store.js';
import { CommandStore, TERMINAL_STATUSES, type CommandOrigin, type CommandRun, type CommandStatus } from './commands.js';
import type { ExecutorPort } from './executor.js';
import { flagCommand, reachesNetwork, touchesProtectedPath, type RiskPaths } from './risk.js';
import { readComputerSettings, updateComputerSettings } from './settings.js';

const COMMANDS_PER_RUN = 8;
const MINUTE_MS = 60_000;
export const COMMAND_MAX_LENGTH = 4_000;
export const REASON_MAX_LENGTH = 200;
const CALL_NAME = 'computer.command';
const ID_LENGTH = 22;
/** Control, zero-width and bidi characters could hide part of a command from the person approving it. */
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;
/** `ps` reports start times to the second; a recorded pid is ours only if it started this close to the row. */
const PROCESS_START_TOLERANCE_MS = 2_000;

const COMMAND_ERRORS = {
  off: '本机执行已关闭，可在设置 → 电脑中打开',
  cwd: '工作目录必须在你的主目录内',
  limit: '本次任务的命令次数已用完',
  denied: '用户拒绝了这条命令',
  protected: '这条命令会访问 Dailybot 自己的数据目录，已拒绝；技能和资料请在设置里管理',
  offline: '这个助手已关闭联网，不能用命令访问网络，已拒绝；需要时可在助手详情的能力里开启',
  expired: '确认已过期，命令没有运行',
  cancelled: '命令已停止',
  startFailed: '命令无法启动',
  interrupted: '宿主在命令运行期间中断，结果未知；请先检查实际状态',
  invalid: '命令或说明无效',
  invisible: '命令包含不可见的控制字符',
  handled: '这条命令已处理',
  taskStopped: '任务已停止，命令不会运行',
} as const;

export type CommandDecision = 'allow_once' | 'always' | 'deny' | 'never';
export interface CommandToolResult {
  status: CommandStatus;
  exitCode?: number;
  durationMs?: number;
  output?: string;
  outputTruncated?: boolean;
  error?: string;
}

interface ComputerDependencies {
  store: ProductStore;
  tasks: { get(id: string): TaskRecord };
  executor: ExecutorPort;
  home: string;
  dataDir: string;
  updatesDir: string;
  /** See RiskPaths.hostPorts. */
  hostPorts: readonly number[];
}

interface CommandInput {
  command: string;
  reason: string;
  cwd?: string;
}

function parseInput(args: unknown): CommandInput | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const value = args as Record<string, unknown>;
  const command = typeof value.command === 'string' ? value.command.trim() : '';
  const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
  if (!command || command.length > COMMAND_MAX_LENGTH || command.includes('\0')) return undefined;
  if (!reason || reason.length > REASON_MAX_LENGTH) return undefined;
  if (value.cwd !== undefined && typeof value.cwd !== 'string') return undefined;
  return { command, reason, cwd: typeof value.cwd === 'string' ? value.cwd.trim() || undefined : undefined };
}

function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function originOf(task: TaskRecord): CommandOrigin {
  return task.origin === 'routine' || task.origin === 'delegation' ? task.origin : 'chat';
}

/** Whether `pid` is still the process this row started, not an unrelated process that reused the number. */
function sameProcess(pid: number, startedAt: string): boolean {
  try {
    // `ps` localizes lstart; the C locale keeps it in the format Date.parse reads.
    const output = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    });
    const started = Date.parse(output.trim());
    return Number.isFinite(started) && Math.abs(started - Date.parse(startedAt)) <= PROCESS_START_TOLERANCE_MS;
  } catch {
    return false;
  }
}

function durationOf(run: CommandRun): number | undefined {
  if (!run.startedAt || !run.finishedAt) return undefined;
  return Date.parse(run.finishedAt) - Date.parse(run.startedAt);
}

/**
 * Records each command before it runs, asks for approval according to the user's setting, then runs it.
 * The command_runs row is the durable truth: waiting, retries of the same tool call and recovery all read it.
 */
export class ComputerCapability {
  readonly commands: CommandStore;
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly controllers = new Map<string, AbortController>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ComputerDependencies) {
    this.commands = new CommandStore(deps.store);
  }

  private get riskPaths(): RiskPaths {
    const { home, dataDir, updatesDir, hostPorts } = this.deps;
    return { home, dataDir, updatesDir, hostPorts };
  }

  async run(args: unknown, runId: string, callId: string, signal?: AbortSignal): Promise<CommandToolResult> {
    let task: TaskRecord;
    try {
      task = this.deps.tasks.get(runId);
    } catch {
      return unavailable();
    }
    if (!task || task.cancellationPending || task.status === 'cancelled') return unavailable();
    const id = createHash('sha256').update(`${runId}:${callId}`).digest('base64url').slice(0, ID_LENGTH);
    const existing = this.commands.get(id);
    const run = existing ?? this.admit(id, task, args);
    if (!('taskId' in run)) return run;
    return this.follow(run, signal);
  }

  private admit(id: string, task: TaskRecord, args: unknown): CommandRun | CommandToolResult {
    const settings = readComputerSettings(this.deps.store);
    if (settings.execution === 'off') return { status: 'denied', error: COMMAND_ERRORS.off };
    const input = parseInput(args);
    if (!input) return { status: 'denied', error: COMMAND_ERRORS.invalid };
    if (INVISIBLE.test(input.command) || INVISIBLE.test(input.reason)) {
      return { status: 'denied', error: COMMAND_ERRORS.invisible };
    }
    const cwd = this.workingDirectory(input.cwd);
    if (!cwd) return { status: 'denied', error: COMMAND_ERRORS.cwd };
    const used = this.deps.store.db
      .prepare('SELECT COUNT(*) as count FROM capability_calls WHERE run_id = ? AND name = ?')
      .get(task.runId, CALL_NAME) as { count: number } | undefined;
    if (Number(used?.count ?? 0) >= COMMANDS_PER_RUN) return { status: 'denied', error: COMMAND_ERRORS.limit };

    // The host refuses these itself, in every mode; the row records the attempt and the reason for the audit table.
    const refusal = this.refusal(input.command, task, cwd);
    const flagged = refusal ?? flagCommand(input.command, this.riskPaths, cwd);
    const auto = settings.execution === 'always' && !flagged;
    const status: CommandStatus = refusal ? 'denied' : auto ? 'approved' : 'pending_approval';
    const origin = originOf(task);
    const now = new Date();
    const run = this.deps.store.transaction(() => {
      this.deps.store.db
        .prepare('INSERT INTO capability_calls(id, run_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, task.runId, CALL_NAME, 'started', now.toISOString());
      return this.commands.insertOnce({
        id,
        taskId: task.taskId,
        runId: task.runId,
        botId: task.botId,
        origin,
        command: input.command,
        cwd,
        reason: input.reason,
        flagged,
        status,
        decidedBy: status === 'pending_approval' ? undefined : 'auto',
        // Frozen on the row: a later change to the setting never moves the deadline of a card already waiting.
        expiresAt: status === 'pending_approval' && origin !== 'chat'
          ? new Date(now.getTime() + settings.unattendedApprovalMinutes * MINUTE_MS).toISOString()
          : undefined,
        output: '',
        outputTruncated: false,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
    });
    this.changed(run);
    return run;
  }

  /**
   * Why the host refuses a command by itself, or undefined. Web off is a capability boundary, not a missing tool
   * (issue #70): the command_runs row keeps the reason in `flagged`, where a confirmation reason would go.
   */
  private refusal(command: string, task: TaskRecord, cwd: string): string | undefined {
    if (touchesProtectedPath(command, this.riskPaths, cwd)) return COMMAND_ERRORS.protected;
    if (!task.capabilities?.web && reachesNetwork(command, this.riskPaths)) return COMMAND_ERRORS.offline;
    return undefined;
  }

  private workingDirectory(input: string | undefined): string | undefined {
    const home = this.deps.home;
    const expanded = !input || input === '~' ? home : input.startsWith('~/') ? join(home, input.slice(2)) : input;
    const absolute = normalize(isAbsolute(expanded) ? expanded : resolve(home, expanded));
    const real = existsSync(absolute) ? realpathSync(absolute) : absolute;
    if (!inside(real, home)) return undefined;
    if (inside(real, this.deps.dataDir) || inside(real, this.deps.updatesDir)) return undefined;
    return real;
  }

  /** Drives one row to a terminal status: waits for a decision, runs it once, or reports what is already stored. */
  private async follow(initial: CommandRun, signal?: AbortSignal): Promise<CommandToolResult> {
    let run = initial;
    for (;;) {
      if (TERMINAL_STATUSES.includes(run.status)) return this.result(run);
      if (signal?.aborted) {
        this.cancel(run.id);
        // Another caller may still be running this row; wait for its end instead of re-checking in a tight loop.
        const after = this.commands.get(run.id);
        if (after && !TERMINAL_STATUSES.includes(after.status)) await this.wake(run.id);
      } else if (run.status === 'pending_approval') {
        const expiresIn = run.expiresAt ? Date.parse(run.expiresAt) - Date.now() : undefined;
        if (expiresIn !== undefined && expiresIn <= 0) {
          if (this.commands.transition(run.id, ['pending_approval'], 'expired')) this.changed(run);
        } else {
          await this.wake(run.id, signal, expiresIn);
        }
      } else if (run.status === 'approved' && !this.controllers.has(run.id)) {
        await this.execute(run, signal);
      } else {
        await this.wake(run.id, signal);
      }
      run = this.commands.get(run.id) as CommandRun;
    }
  }

  private wake(id: string, signal?: AbortSignal, timeoutMs?: number): Promise<void> {
    return new Promise(done => {
      const set = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, set);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        set.delete(finish);
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        done();
      };
      set.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
      if (timeoutMs !== undefined) timer = setTimeout(finish, timeoutMs);
    });
  }

  private taskStopped(taskId: string): boolean {
    try {
      const task = this.deps.tasks.get(taskId);
      return !task || task.status === 'cancelled' || Boolean(task.cancellationPending);
    } catch {
      return true;
    }
  }

  /** The bot whose chat shows this card: a delegated specialist's commands appear in the chat that delegated it. */
  private chatBotId(run: Pick<CommandRun, 'botId' | 'taskId'>): string {
    try {
      const parent = this.deps.tasks.get(run.taskId).parentTaskId;
      return parent ? this.deps.tasks.get(parent).botId : run.botId;
    } catch {
      return run.botId;
    }
  }

  private changed(run: Pick<CommandRun, 'id' | 'botId' | 'taskId'>) {
    const current = this.commands.get(run.id);
    if (current && TERMINAL_STATUSES.includes(current.status)) this.settleCall(current);
    this.deps.store.appendEvent({
      type: 'command.updated',
      botId: this.chatBotId(run),
      taskId: run.taskId,
      data: { commandId: run.id, status: current?.status ?? 'unknown' },
    });
    for (const wake of [...(this.waiters.get(run.id) ?? [])]) wake();
  }

  private execute(run: CommandRun, signal?: AbortSignal): Promise<void> {
    const controller = new AbortController();
    this.controllers.set(run.id, controller);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timeoutMs = readComputerSettings(this.deps.store).commandTimeoutMinutes * 60_000;
    const work = this.queue.then(async () => {
      if (controller.signal.aborted) {
        this.cancel(run.id);
        return;
      }
      if (!this.commands.transition(run.id, ['approved'], 'running', { startedAt: new Date().toISOString() })) return;
      this.changed(run);
      const result = await this.deps.executor.run({
        command: run.command,
        cwd: run.cwd,
        timeoutMs,
        signal: controller.signal,
        onStart: pid => this.commands.transition(run.id, ['running'], 'running', { pid }),
        onOutput: (tail, truncated) => this.commands.setOutput(run.id, tail, truncated),
      });
      const status: CommandStatus = result.startFailed
        ? 'failed'
        : controller.signal.aborted
          ? 'cancelled'
          : result.timedOut
            ? 'timed_out'
            : result.exitCode === 0
              ? 'succeeded'
              : 'failed';
      this.commands.transition(run.id, ['running'], status, {
        finishedAt: new Date().toISOString(),
        exitCode: result.exitCode ?? undefined,
        signal: result.signal ?? undefined,
        output: result.startFailed ? COMMAND_ERRORS.startFailed : result.output,
        outputTruncated: result.outputTruncated,
      });
      this.changed(run);
    });
    this.queue = work.catch(() => undefined);
    return work.finally(() => {
      signal?.removeEventListener('abort', onAbort);
      this.controllers.delete(run.id);
    });
  }

  private settleCall(run: CommandRun) {
    const status = run.status === 'succeeded' ? 'succeeded' : 'failed';
    const own = this.deps.store.db.prepare('SELECT 1 FROM capability_calls WHERE id = ?').get(run.id);
    if (own) {
      this.deps.store.db.prepare("UPDATE capability_calls SET status = ? WHERE id = ? AND status = 'started'").run(status, run.id);
      return;
    }
    // Rows written before calls took the command id carry a random id; settle the oldest such row of this run.
    this.deps.store.db
      .prepare(
        `UPDATE capability_calls SET status = ? WHERE id = (
          SELECT id FROM capability_calls
          WHERE run_id = ? AND name = ? AND status = 'started' AND id NOT IN (SELECT id FROM command_runs)
          ORDER BY created_at LIMIT 1)`
      )
      .run(status, run.runId, CALL_NAME);
  }

  private cancel(id: string) {
    const run = this.commands.get(id);
    if (!run) return;
    if (this.commands.transition(id, ['pending_approval', 'approved'], 'cancelled')) this.changed(run);
    this.controllers.get(id)?.abort();
  }

  private result(run: CommandRun): CommandToolResult {
    if (run.status === 'denied') {
      // A host refusal carries its reason in `flagged`; rows older than that were all protected-path refusals.
      const error = run.decidedBy === 'auto' ? run.flagged ?? COMMAND_ERRORS.protected : COMMAND_ERRORS.denied;
      return { status: 'denied', error };
    }
    if (run.status === 'expired') return { status: 'expired', error: COMMAND_ERRORS.expired };
    if (run.status === 'outcome_unknown') return { status: 'outcome_unknown', error: COMMAND_ERRORS.interrupted };
    if (run.status === 'cancelled' && !run.startedAt) return { status: 'cancelled', error: COMMAND_ERRORS.cancelled };
    const result: CommandToolResult = {
      status: run.status,
      exitCode: run.exitCode,
      durationMs: durationOf(run),
      output: run.output,
      outputTruncated: run.outputTruncated,
    };
    if (run.status === 'cancelled') result.error = COMMAND_ERRORS.cancelled;
    if (run.status === 'timed_out') {
      const minutes = readComputerSettings(this.deps.store).commandTimeoutMinutes;
      result.error = `命令超过 ${minutes} 分钟未结束，已停止`;
    }
    if (run.status === 'failed' && run.signal) result.error = `命令被系统信号 ${run.signal} 结束`;
    else if (run.status === 'failed' && run.exitCode === undefined) result.error = COMMAND_ERRORS.startFailed;
    return result;
  }

  decide(id: string, decision: CommandDecision): CommandRun {
    const run = this.commands.get(id);
    if (!run) throw new AppError('命令不存在', 404);
    if (run.status !== 'pending_approval') throw new AppError(COMMAND_ERRORS.handled, 409);
    // The waiting task's timer pauses while the Mac sleeps; the deadline shown on the card is what holds.
    if (run.expiresAt && Date.parse(run.expiresAt) <= Date.now()) {
      if (this.commands.transition(id, ['pending_approval'], 'expired')) this.changed(run);
      throw new AppError(COMMAND_ERRORS.expired, 409);
    }
    if (this.taskStopped(run.taskId)) {
      this.cancel(id);
      throw new AppError(COMMAND_ERRORS.taskStopped, 409);
    }
    if (decision === 'always') updateComputerSettings(this.deps.store, { execution: 'always' });
    if (decision === 'never') updateComputerSettings(this.deps.store, { execution: 'off' });
    const allow = decision === 'allow_once' || decision === 'always';
    const moved = allow
      ? this.commands.transition(id, ['pending_approval'], 'approved', { decidedBy: 'user' })
      : this.commands.transition(id, ['pending_approval'], 'denied', { decidedBy: 'user' });
    if (!moved) throw new AppError(COMMAND_ERRORS.handled, 409);
    this.changed(run);
    return this.commands.get(id) as CommandRun;
  }

  stop(id: string): CommandRun {
    const run = this.commands.get(id);
    if (!run) throw new AppError('命令不存在', 404);
    if (TERMINAL_STATUSES.includes(run.status)) throw new AppError(COMMAND_ERRORS.handled, 409);
    this.cancel(id);
    return this.commands.get(id) as CommandRun;
  }

  /**
   * Runs before the dispatcher resumes any task. Nothing that was waiting has started, so it expires; a command that
   * was running may have done part of its work, so it is never re-run, only reported as unknown.
   */
  recover() {
    for (const run of this.commands.withStatus(['pending_approval', 'approved'])) {
      if (this.commands.transition(run.id, ['pending_approval', 'approved'], 'expired')) this.changed(run);
    }
    for (const run of this.commands.withStatus(['running'])) {
      if (run.pid && run.startedAt && sameProcess(run.pid, run.startedAt)) {
        try {
          process.kill(-run.pid, 'SIGTERM');
        } catch {
          // The orphan exited between the check and the signal.
        }
      }
      if (this.commands.transition(run.id, ['running'], 'outcome_unknown', { finishedAt: new Date().toISOString() })) {
        this.changed(run);
      }
    }
  }

  status(): { running?: CommandRun; pending: number } {
    return {
      running: this.commands.withStatus(['running'])[0],
      pending: this.commands.waiting(new Date()).length,
    };
  }
}
