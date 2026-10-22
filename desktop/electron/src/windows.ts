// The client's windows, ported from main.rs, startup.rs, progress.rs and update_prompt.rs. The main window holds
// the remote host page and never gets a preload; the bundled local pages (startup overlay, update settings,
// update progress and update prompt) get the preload and nothing else.
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import {
  BrowserWindow,
  WebContentsView,
  app,
  dialog,
  shell,
  type BrowserWindowConstructorOptions,
  type WebContents,
  type WebPreferences,
} from 'electron';
import { shortcutScript, type ShortcutAction } from '../../../src/contracts/shortcuts';
import type { ClientAction } from './client-links';
import { navigationDecision } from './navigation';
import { openChatScript } from './notifications';
import { hostUrl } from './startup';
import { promptMessage, type PromptInfo } from './updates/policy';

const MAIN_TITLE = 'Dailybot';
const MAIN_WIDTH = 1280;
const MAIN_HEIGHT = 820;
const MAIN_MIN_WIDTH = 380;
const MAIN_MIN_HEIGHT = 560;
const STARTUP_PAGE = 'index.html';
const SETTINGS_PAGE = 'settings.html';
const SETTINGS_TITLE = '更新设置';
const SETTINGS_WIDTH = 460;
const SETTINGS_HEIGHT = 380;
const UPDATE_PAGE = 'update.html';
const UPDATE_TITLE = '更新 Dailybot';
const UPDATE_WIDTH = 440;
const UPDATE_HEIGHT = 400;
const PROMPT_PAGE = 'prompt.html';
const PROMPT_TITLE = '更新 Dailybot';
const PROMPT_WIDTH = 480;
const PROMPT_HEIGHT = 440;
const PROMPT_ACCEPT = '立即更新';
const PROMPT_LATER = '稍后';
const SETTINGS_FAILED = '无法打开更新设置';
/** Opens the host page's own settings dialog; it follows the URL hash, so no IPC is needed. */
const OPEN_WEB_SETTINGS = "location.hash = '#settings/general'";
const PRELOAD = 'build/preload.cjs';
const OPEN_COMMAND = '/usr/bin/open';
const BROWSER_PROTOCOLS = new Set(['http:', 'https:']);
const PAGE_LOAD_FAILED_LOG = 'a window page did not load';
const SCRIPT_FAILED_LOG = 'a script on the host page did not run';
const EXTERNAL_FAILED_LOG = 'the system browser did not open a link';

/**
 * The bundled `ui` and `icons` directories. Packaged, electron-builder copies them next to `build` in the app
 * directory; in development the app directory is desktop/electron/app and they sit beside it.
 */
export function shellDir(name: 'ui' | 'icons'): string {
  const appPath = app.getAppPath();
  return app.isPackaged ? join(appPath, name) : resolve(appPath, '..', name);
}

export interface WindowHooks {
  clientAction(action: ClientAction): void;
  /** The main window came to the front. */
  focused(): void;
  log(line: string): void;
}

const isLive = (window: BrowserWindow | null): window is BrowserWindow => window !== null && !window.isDestroyed();

function localPreferences(): WebPreferences {
  return {
    preload: join(app.getAppPath(), PRELOAD),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
  };
}

export class ShellWindows {
  readonly main: BrowserWindow;
  /** What the prompt window shows while an answer is awaited. */
  promptInfo: PromptInfo | null = null;
  private overlay: WebContentsView | null;
  private readonly fitOverlay: () => void;
  private hostOrigin: string | null = null;
  /** A notification clicked before the host page opened: its chat opens with the page. */
  private pendingChat: string | null = null;
  private settings: BrowserWindow | null = null;
  private progress: BrowserWindow | null = null;
  private prompt: BrowserWindow | null = null;
  private promptAnswer: ((accept: boolean) => void) | null = null;
  private quitting = false;

  constructor(private readonly hooks: WindowHooks) {
    this.main = new BrowserWindow({
      title: MAIN_TITLE,
      width: MAIN_WIDTH,
      height: MAIN_HEIGHT,
      minWidth: MAIN_MIN_WIDTH,
      minHeight: MAIN_MIN_HEIGHT,
      useContentSize: true,
      titleBarStyle: 'hiddenInset',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.hideOnClose(this.main);
    this.main.on('focus', () => hooks.focused());
    this.guardMain(this.main.webContents);
    // The startup page covers the main window until the host is up, so the window that later holds the remote
    // page never loads the preload.
    const overlay = new WebContentsView({ webPreferences: localPreferences() });
    this.overlay = overlay;
    this.fitOverlay = () => {
      const { width, height } = this.main.getContentBounds();
      overlay.setBounds({ x: 0, y: 0, width, height });
    };
    this.fitOverlay();
    this.main.on('resize', this.fitOverlay);
    this.main.contentView.addChildView(overlay);
    this.guardLocal(overlay.webContents);
    this.loadLocal(overlay.webContents, STARTUP_PAGE);
  }

  /** Lets windows close for real once the app is quitting (menu, updater or system). */
  markQuitting(): void {
    this.quitting = true;
  }

  showMain(): void {
    if (this.main.isMinimized()) this.main.restore();
    this.main.show();
    this.main.focus();
  }

  anyFocused(): boolean {
    return BrowserWindow.getFocusedWindow() !== null;
  }

  /** The startup page is only removed after the host page loaded; on a failed load it stays to show the error. */
  async openHost(port: number): Promise<void> {
    const url = hostUrl(port, this.pendingChat);
    this.pendingChat = null;
    this.hostOrigin = new URL(url).origin;
    try {
      await this.main.webContents.loadURL(url);
    } catch (error) {
      this.hooks.log(PAGE_LOAD_FAILED_LOG);
      throw error;
    }
    this.removeOverlay();
  }

  /** A notification click: bring the window forward and, for a single plan result, open its chat. */
  openChat(botId: string | null): void {
    this.showMain();
    if (botId === null) return;
    const script = openChatScript(botId);
    if (script === null) return;
    if (this.onHostPage()) this.runOnHostPage(script);
    else this.pendingChat = botId;
  }

  /** Before the host is up the window shows the local startup page, which has no settings. */
  openWebSettings(): void {
    this.showMain();
    if (this.onHostPage()) this.runOnHostPage(OPEN_WEB_SETTINGS);
  }

  /** A page shortcut chosen from the menu; the startup page has none of these controls. */
  runShortcut(action: ShortcutAction): void {
    this.showMain();
    if (this.onHostPage()) this.runOnHostPage(shortcutScript(action));
  }

  openSettings(): void {
    if (isLive(this.settings)) {
      this.settings.show();
      this.settings.focus();
      return;
    }
    const window = this.localWindow({ title: SETTINGS_TITLE, width: SETTINGS_WIDTH, height: SETTINGS_HEIGHT });
    this.settings = window;
    window.webContents.loadFile(join(shellDir('ui'), SETTINGS_PAGE)).catch(() => {
      window.destroy();
      void dialog.showMessageBox({ type: 'error', message: SETTINGS_FAILED });
    });
  }

  showProgress(): void {
    if (isLive(this.progress)) {
      this.progress.show();
      this.progress.focus();
      return;
    }
    const window = this.localWindow({ title: UPDATE_TITLE, width: UPDATE_WIDTH, height: UPDATE_HEIGHT });
    this.progress = window;
    this.loadLocal(window.webContents, UPDATE_PAGE);
  }

  progressVisible(): boolean {
    return isLive(this.progress) && this.progress.isVisible();
  }

  /** Shows the prompt and waits for the answer; closing the window counts as "稍后". */
  async ask(info: PromptInfo): Promise<boolean> {
    this.promptInfo = info;
    const answered = new Promise<boolean>((resolveAnswer) => {
      this.promptAnswer = resolveAnswer;
    });
    try {
      // If the window cannot be shown the native dialog asks instead, so an update is never unreachable.
      return (await this.showPrompt()) ? await answered : await this.askNatively(info);
    } finally {
      this.promptInfo = null;
      this.promptAnswer = null;
      if (isLive(this.prompt)) this.prompt.destroy();
      this.prompt = null;
    }
  }

  /** The page's buttons and the window's close button both end up here; only the first answer counts. */
  answerPrompt(accept: boolean): void {
    const answer = this.promptAnswer;
    this.promptAnswer = null;
    answer?.(accept);
  }

  /** Brings an open prompt to the front; the tray's update entry lands here while the prompt is waiting. */
  focusPrompt(): void {
    if (!isLive(this.prompt)) return;
    this.prompt.show();
    this.prompt.focus();
  }

  /** Opens the link that came with the release, never a URL from the page. */
  openUpdateNotes(): void {
    const url = this.promptInfo?.changesUrl;
    if (url) spawn(OPEN_COMMAND, [url], { stdio: 'ignore' }).on('error', () => this.hooks.log(EXTERNAL_FAILED_LOG));
  }

  private async showPrompt(): Promise<boolean> {
    const window = this.localWindow({
      title: PROMPT_TITLE,
      width: PROMPT_WIDTH,
      height: PROMPT_HEIGHT,
      minimizable: false,
      maximizable: false,
    }, false);
    this.prompt = window;
    window.on('close', () => this.answerPrompt(false));
    try {
      await window.webContents.loadFile(join(shellDir('ui'), PROMPT_PAGE));
      return true;
    } catch {
      return false;
    }
  }

  private async askNatively(info: PromptInfo): Promise<boolean> {
    const { response } = await dialog.showMessageBox({
      title: PROMPT_TITLE,
      message: promptMessage(info, null),
      buttons: [PROMPT_ACCEPT, PROMPT_LATER],
      defaultId: 0,
      cancelId: 1,
    });
    return response === 0;
  }

  /** `keep`: closing only hides the window for reuse; the prompt instead answers "稍后" and is destroyed. */
  private localWindow(options: BrowserWindowConstructorOptions, keep = true): BrowserWindow {
    const window = new BrowserWindow({ ...options, useContentSize: true, resizable: false, webPreferences: localPreferences() });
    this.guardLocal(window.webContents);
    if (keep) this.hideOnClose(window);
    return window;
  }

  private loadLocal(contents: WebContents, page: string): void {
    contents.loadFile(join(shellDir('ui'), page)).catch(() => this.hooks.log(PAGE_LOAD_FAILED_LOG));
  }

  /** Closing only hides: the client stays in the menu bar and the host keeps running. */
  private hideOnClose(window: BrowserWindow): void {
    window.on('close', (event) => {
      if (this.quitting) return;
      event.preventDefault();
      window.hide();
    });
  }

  private onHostPage(): boolean {
    if (this.hostOrigin === null) return false;
    return navigationDecision(this.main.webContents.getURL(), this.hostOrigin).kind === 'inApp';
  }

  private runOnHostPage(script: string): void {
    this.main.webContents.executeJavaScript(script).catch(() => this.hooks.log(SCRIPT_FAILED_LOG));
  }

  private removeOverlay(): void {
    const overlay = this.overlay;
    if (overlay === null) return;
    this.overlay = null;
    this.main.off('resize', this.fitOverlay);
    this.main.contentView.removeChildView(overlay);
    overlay.webContents.close();
  }

  /** Client links run their action; the host's own pages stay; everything else goes to the system browser. */
  private guardMain(contents: WebContents): void {
    contents.on('will-navigate', (event) => {
      const decision = navigationDecision(event.url, this.hostOrigin);
      if (decision.kind === 'inApp') return;
      event.preventDefault();
      if (decision.kind === 'clientAction') this.hooks.clientAction(decision.action);
      else this.openExternal(event.url);
    });
    // A server redirect skips will-navigate; one that leaves the host is stopped rather than loaded in the window.
    contents.on('will-redirect', (event) => {
      if (navigationDecision(event.url, this.hostOrigin).kind !== 'inApp') event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      const decision = navigationDecision(url, this.hostOrigin);
      if (decision.kind === 'clientAction') this.hooks.clientAction(decision.action);
      else this.openExternal(url);
      return { action: 'deny' };
    });
  }

  /** The bundled pages have no links of their own: they never navigate or open windows. */
  private guardLocal(contents: WebContents): void {
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  /** Only web links reach the system browser; other schemes are dropped. */
  private openExternal(url: string): void {
    let protocol: string;
    try {
      protocol = new URL(url).protocol;
    } catch {
      return;
    }
    if (!BROWSER_PROTOCOLS.has(protocol)) return;
    shell.openExternal(url).catch(() => this.hooks.log(EXTERNAL_FAILED_LOG));
  }
}
