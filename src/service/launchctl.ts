import { execFile } from 'node:child_process';
import { SERVICE_LABEL } from './paths.js';

const LAUNCHCTL_PATH = '/bin/launchctl';
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export type LaunchctlAction = 'bootstrap' | 'bootout' | 'kickstart' | 'print';

export function launchctlArgs(
  action: LaunchctlAction,
  uid: number,
  plistPath: string,
  label: string = SERVICE_LABEL,
): string[] {
  const domain = `gui/${uid}`;
  const target = `${domain}/${label}`;
  switch (action) {
    case 'bootstrap':
      return ['bootstrap', domain, plistPath];
    case 'bootout':
      return ['bootout', target];
    case 'kickstart':
      return ['kickstart', '-k', target];
    case 'print':
      return ['print', target];
  }
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ServiceRunner {
  launchctl(args: string[]): Promise<RunResult>;
}

export function systemRunner(): ServiceRunner {
  return {
    launchctl: (args) =>
      new Promise((resolve, reject) => {
        execFile(LAUNCHCTL_PATH, args, { maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
          if (!error) {
            resolve({ code: 0, stdout, stderr });
          } else if (typeof error.code === 'number') {
            resolve({ code: error.code, stdout, stderr });
          } else {
            reject(error);
          }
        });
      }),
  };
}

export interface LaunchdState {
  loaded: boolean;
  pid: number | undefined;
  lastExitCode: number | undefined;
}

function readNumber(text: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(text);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export function parseLaunchctlPrint(result: RunResult): LaunchdState {
  if (result.code !== 0) {
    return { loaded: false, pid: undefined, lastExitCode: undefined };
  }
  return {
    loaded: true,
    pid: readNumber(result.stdout, /^\s*pid = (\d+)\s*$/m),
    lastExitCode: readNumber(result.stdout, /^\s*last exit code = (-?\d+)\s*$/m),
  };
}
