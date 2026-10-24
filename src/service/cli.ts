import { createInterface } from 'node:readline/promises';
import { isAbsolute } from 'node:path';
import { ServiceError, ServiceManager, type ImportChoice, type ServiceDeps, type ServiceStatus } from './manager.js';

export interface ServiceCliIo {
  out(text: string): void;
  isTTY: boolean;
}

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const DEFAULT_LOG_LINES = 50;

const USAGE = [
  '用法：pnpm service <命令> [选项]',
  '  install [--lan] [--import-dev-data | --no-import] [--data-dir <绝对路径>]  安装并启动后台服务',
  '  uninstall                                          卸载服务（保留数据与日志）',
  '  start | stop | restart [--force]                   启动、停止、重启服务（restart 遇到运行中的任务需 --force）',
  '  status                                             查看服务状态',
  '  logs [--lines N]                                   查看日志末尾（默认 50 行）',
  '全局选项：--json 以 JSON 输出',
].join('\n');
const RESTART_HINT = '已构建新版本，尚未重启，运行 pnpm service restart';
// A client-hosted service runs the host inside the app; restarting it never picks up the repository's build.
const RELEASE_HINT = '仓库已构建新版本，但服务由客户端托管，重启用不上它；新代码要经 pnpm release 发布后随客户端更新';
const UNEXPECTED_FAILURE = '服务命令执行失败';
const DIRTY_SUFFIX = '，含未提交改动';
const CREDENTIALS_WARNING = '复制的数据包含模型授权。不要在 pnpm dev 中同时使用真实模型或 Routine，或在其中一个里重新登录模型。';
const ROOT_REFUSED = '请不要用 sudo 或 root 运行 pnpm service';
const ROOT_UID = 0;
const SOURCE_APP = '客户端';
const SOURCE_REPO = '仓库';

class UsageError extends Error {}

interface ParsedArgs {
  command: string;
  json: boolean;
  lan: boolean;
  importChoice: ImportChoice;
  lines: number;
  force: boolean;
  dataDir?: string;
}

const COMMANDS = ['install', 'uninstall', 'start', 'stop', 'restart', 'status', 'logs'];

function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  if (command === undefined || !COMMANDS.includes(command)) throw new UsageError();
  const parsed: ParsedArgs = {
    command, json: false, lan: false, importChoice: 'ask', lines: DEFAULT_LOG_LINES, force: false,
  };
  let importFlag: ImportChoice | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === '--json') {
      parsed.json = true;
    } else if (arg === '--force' && command === 'restart') {
      parsed.force = true;
    } else if (arg === '--lan' && command === 'install') {
      parsed.lan = true;
    } else if ((arg === '--import-dev-data' || arg === '--no-import') && command === 'install') {
      const choice: ImportChoice = arg === '--import-dev-data' ? 'import' : 'skip';
      if (importFlag !== undefined && importFlag !== choice) throw new UsageError();
      importFlag = choice;
    } else if (arg === '--data-dir' && command === 'install') {
      index += 1;
      const value = rest[index] ?? '';
      if (!isAbsolute(value)) throw new UsageError();
      parsed.dataDir = value;
    } else if (arg === '--lines' && command === 'logs') {
      index += 1;
      const value = rest[index] ?? '';
      if (!/^\d+$/.test(value)) throw new UsageError();
      parsed.lines = Number(value);
    } else {
      throw new UsageError();
    }
  }
  parsed.importChoice = importFlag ?? 'ask';
  return parsed;
}

function yesNo(value: boolean): string {
  return value ? '是' : '否';
}

function formatHealth(status: ServiceStatus): string {
  if (status.health === null) return '无';
  if (status.health.ok) return '正常';
  return `异常（${status.health.reasons.join('；')}）`;
}

function formatVersion(status: ServiceStatus): string {
  if (status.version === null) return '未知';
  const base = `${status.version.version} · ${status.version.commit.slice(0, 7)}（构建于 ${status.version.builtAt}）`;
  return status.version.dirty ? `${base}${DIRTY_SUFFIX}` : base;
}

function statusLines(status: ServiceStatus): string[] {
  const lines = [
    `安装：${yesNo(status.installed)}`,
    `运行：${yesNo(status.running)}`,
    `PID：${status.pid ?? '无'}`,
    `端口：${status.port}`,
    `数据目录：${status.dataDir}`,
    `局域网：${yesNo(status.lan)}`,
    `托管方：${status.source === 'app' ? SOURCE_APP : SOURCE_REPO}`,
    `版本：${formatVersion(status)}`,
    `健康：${formatHealth(status)}`,
    `日志：${status.logs.stdout}`,
    `错误日志：${status.logs.stderr}`,
  ];
  if (status.lastExitCode !== null) lines.push(`上次退出码：${status.lastExitCode}`);
  if (status.restartNeeded) lines.push(status.source === 'app' ? RELEASE_HINT : RESTART_HINT);
  for (const problem of status.problems) lines.push(`问题：${problem}`);
  return lines;
}

async function confirmOnTerminal(source: string, target: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const prompt = `发现开发数据 ${source}，是否复制到 ${target}？原目录不会改动\n${CREDENTIALS_WARNING}\n[y/N] `;
    const answer = await rl.question(prompt);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

type Payload = Record<string, unknown>;

async function execute(args: ParsedArgs, manager: ServiceManager): Promise<{ payload: Payload; text: string[] }> {
  switch (args.command) {
    case 'install': {
      const result = await manager.install({ lan: args.lan, importChoice: args.importChoice, dataDir: args.dataDir });
      const head = result.changed ? '服务已安装并启动' : '服务已是最新配置，无需改动';
      const imported = result.imported ? ['已复制开发数据到服务数据目录', CREDENTIALS_WARNING] : [];
      // Bookmarks and paired phones keep the old address, so a port change is said out loud.
      const moved = result.previousPort === undefined ? [] : [`端口已从 ${result.previousPort} 改为 ${result.status.port}`];
      return { payload: result, text: [head, ...moved, ...imported, ...statusLines(result.status)] };
    }
    case 'uninstall': {
      const result = await manager.uninstall();
      const head = result.removed ? '服务已卸载' : '服务未安装';
      const kept = [`数据目录（已保留）：${result.dataDir}`, `日志目录（已保留）：${result.logDir}`];
      return { payload: result, text: [head, ...kept] };
    }
    case 'start':
    case 'stop': {
      const status = await manager[args.command]();
      return { payload: { status }, text: statusLines(status) };
    }
    case 'restart': {
      const status = await manager.restart({ force: args.force });
      return { payload: { status }, text: statusLines(status) };
    }
    case 'logs': {
      const logs = manager.logs(args.lines);
      return { payload: logs, text: ['== host.log ==', ...logs.stdout, '== host.err.log ==', ...logs.stderr] };
    }
    default: {
      const status = await manager.status();
      return { payload: { status }, text: statusLines(status) };
    }
  }
}

export async function runServiceCli(argv: string[], deps: ServiceDeps, io: ServiceCliIo): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.out(USAGE);
    return EXIT_USAGE;
  }
  const interactive = io.isTTY && !args.json;
  const manager = new ServiceManager(interactive ? { ...deps, confirmImport: confirmOnTerminal } : deps);
  try {
    if (deps.uid === ROOT_UID) throw new ServiceError(ROOT_REFUSED);
    const result = await execute(args, manager);
    io.out(args.json ? JSON.stringify({ ok: true, ...result.payload }) : result.text.join('\n'));
    return EXIT_OK;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const readable = error instanceof ServiceError ? message : `${UNEXPECTED_FAILURE}：${message}`;
    io.out(args.json ? JSON.stringify({ ok: false, error: readable }) : readable);
    return EXIT_FAILED;
  }
}
