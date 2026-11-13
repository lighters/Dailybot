import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PAGE_COMMANDS,
  answerPromptArgs,
  commandAllowed,
  commandErrorText,
  type LocalPage,
} from '../desktop/electron/src/ipc';

const uiRoot = '/Applications/Dailybot.app/Contents/Resources/app.asar/ui';
const pageUrl = (page: string, root = uiRoot): string => pathToFileURL(join(root, page)).href;
const pages = Object.keys(PAGE_COMMANDS) as LocalPage[];
const allCommands = pages.flatMap((page) => PAGE_COMMANDS[page]);

describe('local page commands', () => {
  it('keeps each public updater command on its own bundled page', () => {
    expect(PAGE_COMMANDS).toEqual({
      'index.html': ['host_state', 'retry_startup'],
      'settings.html': ['update_channel', 'open_download'],
      'update.html': ['update_progress', 'cancel_update'],
      'prompt.html': ['update_prompt', 'answer_update_prompt', 'open_update_notes'],
    });
  });

  it('allows each page only its own commands', () => {
    for (const page of pages) {
      for (const command of allCommands) {
        expect(commandAllowed(command, pageUrl(page), uiRoot)).toBe(PAGE_COMMANDS[page].includes(command));
      }
    }
  });

  it('refuses every command from the host page', () => {
    for (const command of allCommands) expect(commandAllowed(command, 'http://127.0.0.1:4317/', uiRoot)).toBe(false);
  });

  it('refuses a same-named file outside the bundled pages', () => {
    expect(commandAllowed('open_download', pageUrl('settings.html', '/tmp/ui'), uiRoot)).toBe(false);
    expect(commandAllowed('open_download', pageUrl('settings.html', `${uiRoot}/nested`), uiRoot)).toBe(false);
    expect(commandAllowed('host_state', `file://${uiRoot}/../ui-copy/index.html`, uiRoot)).toBe(false);
  });

  it('refuses unknown commands, pages and sender URLs that do not parse', () => {
    for (const removed of ['token_configured', 'save_token', 'clear_token']) {
      expect(commandAllowed(removed, pageUrl('settings.html'), uiRoot)).toBe(false);
    }
    expect(commandAllowed('uninstall', pageUrl('index.html'), uiRoot)).toBe(false);
    expect(commandAllowed('host_state', pageUrl('other.html'), uiRoot)).toBe(false);
    expect(commandAllowed('host_state', '', uiRoot)).toBe(false);
  });
});

describe('command arguments', () => {
  it('reads the prompt answer only from a boolean field', () => {
    expect(answerPromptArgs({ accept: true })).toBe(true);
    expect(answerPromptArgs({ accept: false })).toBe(false);
    expect(() => answerPromptArgs({ accept: 'yes' })).toThrow();
    expect(() => answerPromptArgs(undefined)).toThrow();
  });
});

describe('command error text', () => {
  const GENERIC = '操作没有完成，请重试';

  it("passes on only the shell's own fixed messages", () => {
    let badArguments: unknown = null;
    try {
      answerPromptArgs(null);
    } catch (error) {
      badArguments = error;
    }
    expect(commandErrorText(badArguments)).toBe('命令参数无效');
  });

  it('replaces any other error with the fixed retry text', () => {
    expect(commandErrorText(new Error("EACCES: permission denied, open '/Users/x/Library/token'"))).toBe(GENERIC);
    expect(commandErrorText('a thrown string')).toBe(GENERIC);
    expect(commandErrorText(undefined)).toBe(GENERIC);
  });
});
