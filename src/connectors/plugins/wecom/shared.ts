import {
  asArray,
  asNumber,
  asRecord,
  asString,
  ConnectorError,
  type ConnectorProcess,
  type ProcessOutput,
} from '../../framework/contract.js';

/** wecom-cli's own error codes (lib, transport, bin, fallback); anything else is the WeCom backend's. */
const CLI_CODES = { min: 893_000, max: 893_999 };
/** Backend codes for an expired or revoked token, after the CLI's own silent refresh has failed. */
const TOKEN_CODES = new Set([853_004, 853_005]);
const USAGE_EXIT_CODE = 2;
const USAGE = '企业微信 CLI 不接受这些参数';

export const WECOM_LOGIN_HINT = [
  '企业微信 CLI 还没有授权。扫码登录需要在终端里等待，设置页还不能代办：',
  '请在终端运行 WECOM_CLI_CONFIG_DIR="<Dailybot 数据目录>/connector-state/wecom" wecom-cli auth init，',
  '用企业微信扫码确认后，再回到这里点连接。',
].join('');

function cliCode(code: number | undefined): boolean {
  return code === undefined || (code >= CLI_CODES.min && code <= CLI_CODES.max);
}

function parse(stdout: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(stdout);
    return value && typeof value === 'object' && !Array.isArray(value) ? asRecord(value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Turns one CLI run into its JSON body or a readable error. The CLI prints `{ error: { type, code, message } }` on
 * stdout; its message may echo request details, so only the code is passed on. For a write, once the program has
 * run, only a refusal that provably happened before sending (usage, auth, a backend errcode) is definite.
 */
export function cliResult(output: ProcessOutput, write = false): Record<string, unknown> {
  const body = parse(output.stdout);
  if (output.exitCode === USAGE_EXIT_CODE) throw new ConnectorError('invalid', USAGE);
  if (!body) throw new ConnectorError(write ? 'uncertain' : 'unavailable', '企业微信 CLI 没有返回可读的结果');
  if (body.error !== undefined) {
    const error = asRecord(body.error);
    const code = asNumber(error.code);
    if (asString(error.type) === 'AuthError' || (code !== undefined && TOKEN_CODES.has(code))) {
      throw new ConnectorError('needs_reauth', WECOM_LOGIN_HINT);
    }
    if (asString(error.type) === 'UsageError') throw new ConnectorError('invalid', USAGE);
    if (cliCode(code)) throw new ConnectorError(write ? 'uncertain' : 'unavailable', '企业微信 CLI 暂时不可用，请稍后再试');
    throw new ConnectorError('invalid', `企业微信返回错误（代码 ${code}）`);
  }
  const errcode = asNumber(body.errcode);
  if (errcode !== undefined && errcode !== 0) {
    if (TOKEN_CODES.has(errcode)) throw new ConnectorError('needs_reauth', WECOM_LOGIN_HINT);
    throw new ConnectorError('invalid', `企业微信返回错误（代码 ${errcode}）`);
  }
  if (output.exitCode !== 0) throw new ConnectorError(write ? 'uncertain' : 'unavailable', '企业微信 CLI 运行失败，请稍后再试');
  return body;
}

/** The argument list for one method: `wecom-cli <service> [resource...] <method> --json '<body>'`. */
export function cliArgs(method: readonly string[], body?: Record<string, unknown>): string[] {
  return body ? [...method, '--json', JSON.stringify(body)] : [...method];
}

export async function readCli(
  program: ConnectorProcess,
  method: readonly string[],
  body?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return cliResult(await program.run(cliArgs(method, body)));
}

/** The sessions the bot may currently send to (recent ones only, newest first). */
export async function recentSessions(program: ConnectorProcess): Promise<Record<string, unknown>[]> {
  return asArray((await readCli(program, ['message', 'aibot', 'sessions', 'list'])).sessions).map(asRecord);
}

/** The id after a `<kind>:` prefix; the framework has already checked the prefix against the grant. */
export function resourceId(repo: string): string {
  return repo.slice(repo.indexOf(':') + 1);
}
