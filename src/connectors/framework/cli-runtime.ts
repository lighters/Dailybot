import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { ConnectorError } from './contract.js';
import { createConnectorProcess, type ProcessTarget } from './process.js';

export const WECOM_CLI_MINIMUM_VERSION = '1.3.4';
const VERSION_TIMEOUT_MS = 10_000;
const MACOS_DIRECTORIES = ['/opt/homebrew/bin', '/usr/local/bin'];
const VERSION_MESSAGE = `无法确认企业微信连接组件版本，请安装官方 wecom-cli ${WECOM_CLI_MINIMUM_VERSION} 或更新的稳定版本`;
const MISSING_MESSAGE = `未找到企业微信连接组件，请安装官方 wecom-cli ${WECOM_CLI_MINIMUM_VERSION} 或更新的稳定版本，或填写程序完整路径`;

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
  const minimum = WECOM_CLI_MINIMUM_VERSION.split('.').map(Number);
  for (let index = 0; index < minimum.length; index += 1) {
    if (actual[index] !== minimum[index]) return actual[index] > minimum[index];
  }
  return true;
}

/** Resolve only the official adapter's command. Probe with its private state environment, never the host's login. */
export async function resolveWecomCli(target: ProcessTarget): Promise<{ target: ProcessTarget; version: string }> {
  const directories = (target.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  const candidates: string[] = [];
  if (isAbsolute(target.command)) {
    candidates.push(target.command);
  } else if (target.command === 'wecom-cli') {
    const search = process.platform === 'darwin' ? [...directories, ...MACOS_DIRECTORIES] : directories;
    candidates.push(...new Set(search.map(directory => join(directory, 'wecom-cli'))));
  } else {
    throw new ConnectorError('invalid', '企业微信连接组件需要使用程序完整路径');
  }
  let command: string | undefined;
  for (const candidate of candidates) {
    if (await executable(candidate)) {
      command = candidate;
      break;
    }
  }
  if (!command) throw new ConnectorError('unavailable', MISSING_MESSAGE);

  // npm's official launcher uses /usr/bin/env node; GUI hosts need the running Node directory on PATH.
  const env = { ...target.env, PATH: [...new Set([dirname(process.execPath), ...directories])].join(delimiter) };
  const resolved = { ...target, command, env };
  let version: string | undefined;
  try {
    const probe = createConnectorProcess({ ...resolved, timeoutMs: VERSION_TIMEOUT_MS });
    const output = await probe.run(['--version']);
    if (output.exitCode === 0) {
      version = /^wecom-cli (\d+\.\d+\.\d+)(?=\s|$)/.exec(output.stdout.trim())?.[1];
    }
  } catch {
    throw new ConnectorError('unavailable', VERSION_MESSAGE);
  }
  if (!version || !supported(version)) throw new ConnectorError('unavailable', VERSION_MESSAGE);
  return { target: resolved, version };
}
