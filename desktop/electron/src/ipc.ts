// Which bundled page may call which shell command, and the checks on command arguments. The remote host page has
// no preload, so this is the second fence: a command is served only to the one local page that needs it.
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMPTY_TOKEN, WRITE_FAILED } from './token';

export type LocalPage = 'index.html' | 'settings.html' | 'update.html' | 'prompt.html';

export const PAGE_COMMANDS: Record<LocalPage, readonly string[]> = {
  'index.html': ['host_state', 'retry_startup'],
  'settings.html': ['token_configured', 'save_token', 'clear_token'],
  'update.html': ['update_progress', 'cancel_update'],
  'prompt.html': ['update_prompt', 'answer_update_prompt', 'open_update_notes'],
};

const FILE_PROTOCOL = 'file:';
const BAD_ARGUMENTS = '命令参数无效';
const COMMAND_FAILED = '操作没有完成，请重试';
// Written by the shell itself and safe to show; any other error may carry a local path or the token.
const SHOWN_ERRORS: ReadonlySet<string> = new Set([EMPTY_TOKEN, WRITE_FAILED, BAD_ARGUMENTS]);

function isLocalPage(name: string): name is LocalPage {
  return Object.hasOwn(PAGE_COMMANDS, name);
}

/** `senderUrl` must be file://<uiRoot>/<page>; the URL parser has already resolved any dot segments. */
export function commandAllowed(command: string, senderUrl: string, uiRoot: string): boolean {
  let path: string;
  try {
    const parsed = new URL(senderUrl);
    if (parsed.protocol !== FILE_PROTOCOL || parsed.host !== '') return false;
    path = fileURLToPath(parsed);
  } catch {
    return false;
  }
  const page = basename(path);
  if (dirname(path) !== resolve(uiRoot) || !isLocalPage(page)) return false;
  return PAGE_COMMANDS[page].includes(command);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function saveTokenArgs(args: unknown): string {
  if (!isRecord(args) || typeof args.token !== 'string') throw new Error(BAD_ARGUMENTS);
  return args.token;
}

export function answerPromptArgs(args: unknown): boolean {
  if (!isRecord(args) || typeof args.accept !== 'boolean') throw new Error(BAD_ARGUMENTS);
  return args.accept;
}

/** The text a local page gets for a failed command. */
export function commandErrorText(error: unknown): string {
  return error instanceof Error && SHOWN_ERRORS.has(error.message) ? error.message : COMMAND_FAILED;
}
