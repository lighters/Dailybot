import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { ConnectorError } from './contract.js';
import { createConnectorProcess, type ProcessTarget } from './process.js';
import { WECOM_CLI_VERSION } from './wecom-install.js';

const VERSION_TIMEOUT_MS = 10_000;
const MACOS_DIRECTORIES = ['/opt/homebrew/bin', '/usr/local/bin'];
const VERSION_MESSAGE = `无法确认企业微信连接组件版本，请安装官方 wecom-cli ${WECOM_CLI_VERSION} 或更新的稳定版本`;
const MISSING_MESSAGE = `未找到企业微信连接组件，请安装官方 wecom-cli ${WECOM_CLI_VERSION} 或更新的稳定版本，或填写程序完整路径`;

export class WecomCliUnavailable extends ConnectorError {
  constructor(message: string) {
    super('unavailable', message);
  }
}

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    // An absent, inaccessible or non-file candidate is unavailable; never execute a guessed relative path.
    return false;
  }
}

function supported(version: string): boolean {
  const actual = version.split('.').map(Number);
  const minimum = WECOM_CLI_VERSION.split('.').map(Number);
  for (let index = 0; index < minimum.length; index += 1) {
    if (actual[index] !== minimum[index]) return actual[index] > minimum[index];
  }
  return true;
}

async function readVersion(target: ProcessTarget, signal: AbortSignal): Promise<string | undefined> {
  try {
    const probe = createConnectorProcess({ ...target, signal, timeoutMs: VERSION_TIMEOUT_MS });
    const output = await probe.run(['--version']);
    if (output.exitCode !== 0) return undefined;
    const version = /^wecom-cli (\d+\.\d+\.\d+)(?=\s|$)/.exec(output.stdout.trim())?.[1];
    return version && supported(version) ? version : undefined;
  } catch {
    // A failed probe is reported as an unavailable version if no candidate can be used.
    return undefined;
  }
}

/** Resolve only the official adapter's command. Probe with its private state environment, never the host's login. */
export async function resolveWecomCli(
  target: ProcessTarget,
  managedProgram?: string,
  managedOnly = false,
): Promise<{ target: ProcessTarget; version: string }> {
  const directories = (target.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  const candidates: string[] = [];
  if (isAbsolute(target.command)) {
    candidates.push(target.command);
  } else if (target.command === 'wecom-cli') {
    if (managedProgram) candidates.push(managedProgram);
    const search = process.platform === 'darwin' ? [...directories, ...MACOS_DIRECTORIES] : directories;
    if (!managedOnly) candidates.push(...search.map(directory => join(directory, 'wecom-cli')));
  } else {
    throw new ConnectorError('invalid', '企业微信连接组件需要使用程序完整路径');
  }
  // npm's official launcher uses /usr/bin/env node; GUI hosts need the running Node directory on PATH.
  const env = { ...target.env, PATH: [...new Set([dirname(process.execPath), ...directories])].join(delimiter) };
  const deadline = AbortSignal.timeout(VERSION_TIMEOUT_MS);
  const signal = target.signal ? AbortSignal.any([target.signal, deadline]) : deadline;
  let located = false;
  for (const command of new Set(candidates)) {
    if (signal.aborted) break;
    if (!await executable(command)) continue;
    located = true;
    const resolved = { ...target, command, env };
    const version = await readVersion(resolved, signal);
    if (version) return { target: resolved, version };
  }
  throw new WecomCliUnavailable(located ? VERSION_MESSAGE : MISSING_MESSAGE);
}
