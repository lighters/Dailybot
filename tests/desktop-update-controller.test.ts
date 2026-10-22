import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplyHost, DownloadEvent, Updater } from '../desktop/electron/src/updates/apply';
import {
  UPDATE_CHECK_INTERVAL_MS,
  UpdateController,
  type AvailableUpdate,
  type UpdateFeed,
  type UpdateUi,
} from '../desktop/electron/src/updates/controller';
import type { PromptInfo } from '../desktop/electron/src/updates/policy';
import { ApplyProgress } from '../desktop/electron/src/updates/progress';
import type { UpdateRoots } from '../desktop/electron/src/updates/recover';
import { FeedFailure } from '../desktop/electron/src/updates/feed';
import { keepResult, readResult, recordFailedVersion } from '../desktop/electron/src/updates/state';

const CURRENT = '0.1';
const NEW = '0.2';
const TOKEN = 'ghp_test_token';
const NOW = new Date(Date.UTC(2026, 9, 21, 8, 0, 0));
const SKIPPED = '0.2 上次更新失败，不再自动提示；可以用“检查更新”重试';
const DOWNLOAD_FAILED = '更新失败：下载更新失败';
// Four 10-byte chunks of this total read 0%, 0%, 0% and 1%: the status line must change only twice.
const CHUNKED_TOTAL = 4000;

type Call = [string, ...unknown[]];

interface RecordingUi extends UpdateUi {
  calls: Call[];
  answers: boolean[];
  windowOpen: boolean;
  asked: PromptInfo[];
}

function recordingUi(): RecordingUi {
  const ui: RecordingUi = {
    calls: [],
    answers: [],
    windowOpen: false,
    asked: [],
    setStatus: (text, actionable) => ui.calls.push(['setStatus', text, actionable]),
    notify: (text) => ui.calls.push(['notify', text]),
    ask: async (info) => {
      ui.calls.push(['ask', info.version]);
      ui.asked.push(info);
      return ui.answers.shift() ?? false;
    },
    info: (title, text) => ui.calls.push(['info', title, text]),
    error: async (title, text) => {
      ui.calls.push(['error', title, text]);
    },
    focusPrompt: () => ui.calls.push(['focusPrompt']),
    showProgress: () => {
      ui.calls.push(['showProgress']);
      ui.windowOpen = true;
    },
    progressVisible: () => ui.windowOpen,
  };
  return ui;
}

interface ScriptedUpdater extends Updater {
  installs: number;
  /** Resolves once quitAndInstall was called; on success the app quits, so that call never settles. */
  installed: Promise<void>;
  /** How the next download ends. */
  script: 'fail' | 'complete' | 'chunks';
}

function scriptedUpdater(): ScriptedUpdater {
  let markInstalled: () => void = () => undefined;
  const updater: ScriptedUpdater = {
    installs: 0,
    installed: new Promise<void>((resolve) => {
      markInstalled = resolve;
    }),
    script: 'fail',
    download(onEvent: (event: DownloadEvent) => void) {
      if (updater.script === 'fail') {
        return { done: Promise.reject(new Error('GET https://x/?token=ghp_probe_secret 500')), abort: () => undefined };
      }
      const total = updater.script === 'chunks' ? CHUNKED_TOTAL : 40;
      for (const bytes of [10, 10, 10, 10]) onEvent({ kind: 'chunk', bytes, total });
      if (updater.script === 'complete') onEvent({ kind: 'received' });
      return {
        done: updater.script === 'complete' ? Promise.resolve({ version: NEW }) : Promise.reject(new Error('aborted')),
        abort: () => undefined,
      };
    },
    quitAndInstall() {
      updater.installs += 1;
      markInstalled();
      return new Promise<void>(() => undefined);
    },
  };
  return updater;
}

let sandbox = '';
let ui: RecordingUi;
let feed: UpdateFeed;
let found: AvailableUpdate | null;
let updater: ScriptedUpdater;
let progress: ApplyProgress;
let controller: UpdateController;
let logLines: string[];
let token: string | null;
let dataDirReads: number;
let roots: UpdateRoots;
let hostSteps: string[];

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'dailybot-update-controller-'));
  const dataDir = join(sandbox, 'data');
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'bots.sqlite'), 'data');
  const bundle = join(sandbox, 'Applications', 'Dailybot.app');
  mkdirSync(join(bundle, 'Contents'), { recursive: true });
  roots = { updatesRoot: join(sandbox, 'Dailybot Updates'), bundle, logDir: join(sandbox, 'logs') };
  ui = recordingUi();
  found = { version: NEW, notes: '· 新功能：说明' };
  feed = {
    check: async (given) => {
      expect(given).toBe(TOKEN);
      return found;
    },
  };
  updater = scriptedUpdater();
  logLines = [];
  token = TOKEN;
  dataDirReads = 0;
  hostSteps = [];
  const host: ApplyHost = {
    stop: async () => {
      hostSteps.push('stop');
    },
    start: async () => {
      hostSteps.push('start');
    },
  };
  progress = new ApplyProgress((state, text) => controller.progressChanged(state, text));
  controller = new UpdateController({
    feed: { check: (given) => feed.check(given) },
    updater,
    host,
    ui,
    progress,
    roots,
    current: CURRENT,
    loadToken: () => token,
    activeTasks: async () => 2,
    dataDir: async () => {
      dataDirReads += 1;
      return dataDir;
    },
    now: () => NOW,
    log: (line) => logLines.push(line),
  });
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

const named = (name: string): Call[] => ui.calls.filter((call) => call[0] === name);

describe('update checks', () => {
  it('offers a new version found by an automatic check and notifies it once', async () => {
    await controller.refresh(false);
    await controller.refresh(false);
    expect(ui.calls).toContainEqual(['setStatus', '更新到 0.2', true]);
    expect(named('notify')).toEqual([['notify', '发现新版本 0.2']]);
    expect(named('ask')).toEqual([['ask', NEW]]);
    expect(ui.asked[0]).toMatchObject({ version: NEW, current: CURRENT, activeTasks: 2, failedBefore: false });
    expect(ui.asked[0]?.highlights).toEqual([{ title: '新功能', summary: '说明' }]);
  });

  it('stops prompting automatically after "later" but a manual check still prompts', async () => {
    await controller.refresh(false);
    await controller.refresh(false);
    expect(named('ask')).toHaveLength(1);
    await controller.refresh(true);
    expect(named('ask')).toHaveLength(2);
    expect(dataDirReads, 'the data directory is only read after the user accepts').toBe(0);
  });

  it('skips the failed version on automatic checks and offers it as a retry on a manual check', async () => {
    recordFailedVersion(roots.updatesRoot, NEW);
    await controller.refresh(false);
    expect(ui.calls).toContainEqual(['setStatus', SKIPPED, false]);
    expect(named('ask')).toHaveLength(0);
    await controller.refresh(true);
    expect(named('ask')).toHaveLength(1);
    expect(ui.asked[0]?.failedBefore).toBe(true);
  });

  it('says it is up to date and answers a manual check with a dialog', async () => {
    found = null;
    await controller.refresh(false);
    expect(ui.calls).toEqual([['setStatus', '已是最新版本', false]]);
    await controller.refresh(true);
    expect(ui.calls.slice(1)).toEqual([
      ['setStatus', '正在检查更新…', false],
      ['setStatus', '已是最新版本', false],
      ['info', '检查更新', '已是最新版本'],
    ]);
  });

  it('shows a missing token on the status line only, without a notification', async () => {
    token = null;
    await controller.refresh(false);
    await controller.refresh(false);
    expect(ui.calls).toEqual([
      ['setStatus', '自动更新未设置', false],
      ['setStatus', '自动更新未设置', false],
    ]);
  });

  it('notifies a repeated check failure once and keeps an update already found', async () => {
    await controller.refresh(false);
    feed.check = async () => {
      throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });
    };
    ui.calls = [];
    await controller.refresh(false);
    await controller.refresh(false);
    expect(ui.calls).toEqual([
      ['setStatus', '更新到 0.2', true],
      ['notify', '无法连接 GitHub，稍后自动重试'],
      ['setStatus', '更新到 0.2', true],
    ]);
  });

  it('never shows or logs the raw updater error text', async () => {
    const secret = 'ghp_probe_secret';
    feed.check = async () => {
      throw Object.assign(new Error(`GET https://x/?token=${secret} 403 {"message":"Bad"}`), { statusCode: 403 });
    };
    await controller.refresh(true);
    expect(JSON.stringify([ui.calls, logLines])).not.toContain(secret);
    expect(ui.calls).toContainEqual(['setStatus', '更新令牌无效或已过期，请在更新设置中重新填写', false]);
  });

  it('shows a rejected token from the release pre-flight as a token problem', async () => {
    feed.check = async () => {
      throw new FeedFailure('unauthorized', 401);
    };
    await controller.refresh(false);
    expect(ui.calls).toEqual([
      ['setStatus', '更新令牌无效或已过期，请在更新设置中重新填写', false],
      ['notify', '更新令牌无效或已过期，请在更新设置中重新填写'],
    ]);
  });

  it('shows an offline pre-flight as a connection problem, not as a missing release', async () => {
    feed.check = async () => {
      throw new FeedFailure('network', null);
    };
    await controller.refresh(false);
    expect(ui.calls).toEqual([
      ['setStatus', '无法连接 GitHub，稍后自动重试', false],
      ['notify', '无法连接 GitHub，稍后自动重试'],
    ]);
    expect(JSON.stringify(ui.calls)).not.toContain('还没有发布的版本');
  });

  it('brings the open prompt forward instead of opening a second one', async () => {
    let answer: (accepted: boolean) => void = () => undefined;
    ui.ask = (info) => {
      ui.calls.push(['ask', info.version]);
      return new Promise<boolean>((resolve) => {
        answer = resolve;
      });
    };
    const first = controller.refresh(false);
    await vi.waitFor(() => expect(named('ask')).toHaveLength(1));
    await controller.openPrompt();
    expect(named('ask')).toHaveLength(1);
    expect(named('focusPrompt')).toHaveLength(1);
    answer(false);
    await first;
  });

  it('waits UPDATE_CHECK_INTERVAL_MS between two scheduled checks and schedules only once', async () => {
    let checks = 0;
    feed.check = async () => {
      checks += 1;
      return null;
    };
    const timers: Array<{ fn: () => void; ms: number }> = [];
    let timerSet: () => void = () => undefined;
    const setTimer = (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      timerSet();
    };
    const nextTimer = () =>
      new Promise<void>((resolve) => {
        timerSet = resolve;
      });
    let waiting = nextTimer();
    controller.schedule(setTimer);
    controller.schedule(setTimer);
    await waiting;
    expect(checks).toBe(1);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.ms).toBe(UPDATE_CHECK_INTERVAL_MS);
    expect(UPDATE_CHECK_INTERVAL_MS).toBe(6 * 60 * 60 * 1000);
    waiting = nextTimer();
    timers[0]?.fn();
    await waiting;
    expect(checks).toBe(2);
    expect(timers.map((timer) => timer.ms)).toEqual([UPDATE_CHECK_INTERVAL_MS, UPDATE_CHECK_INTERVAL_MS]);
  });
});

describe('applying an accepted update', () => {
  it('shows a failure only in the open progress window', async () => {
    ui.answers = [true];
    await controller.refresh(false);
    expect(named('showProgress')).toHaveLength(1);
    expect(progress.snapshot()?.error).toBe(DOWNLOAD_FAILED);
    expect(named('error')).toHaveLength(0);
    expect(named('info')).toHaveLength(0);
    expect(named('notify')).toContainEqual(['notify', DOWNLOAD_FAILED]);
    expect(readResult(roots.updatesRoot), 'the window showed the result, so it is not shown again').toBeNull();
    expect(ui.calls.at(-1)?.[0]).toBe('notify');
    expect(ui.calls).toContainEqual(['setStatus', '更新到 0.2 失败，点此重试', true]);
    expect(JSON.stringify([ui.calls, logLines])).not.toContain('ghp_probe_secret');
  });

  it('shows the recorded failure in the result dialog when the window was closed', async () => {
    ui.answers = [true];
    ui.showProgress = () => ui.calls.push(['showProgress']);
    await controller.refresh(false);
    expect(named('error')).toEqual([['error', 'Dailybot 更新', DOWNLOAD_FAILED]]);
    expect(readResult(roots.updatesRoot)).toBeNull();
  });

  it('reopens the progress window instead of the prompt and keeps checks off the status line while it runs', async () => {
    progress.begin(NEW);
    await controller.openPrompt();
    expect(ui.calls).toEqual([['setStatus', '正在更新：准备', true], ['showProgress']]);
    found = null;
    await controller.refresh(false);
    expect(named('setStatus')).toHaveLength(1);
  });

  it('does not check while an update runs; a manual check reopens the progress window instead', async () => {
    progress.begin(NEW);
    let checks = 0;
    feed = {
      check: async () => {
        checks += 1;
        return found;
      },
    };
    await controller.refresh(false);
    expect(ui.calls).toEqual([['setStatus', '正在更新：准备', true]]);
    await controller.refresh(true);
    expect(checks).toBe(0);
    expect(ui.calls).toEqual([['setStatus', '正在更新：准备', true], ['showProgress']]);
  });

  it('mirrors the progress on the status line once per distinct text and offers the update again after a cancel', async () => {
    updater.script = 'chunks';
    ui.answers = [true];
    let cancelled = false;
    const download = updater.download.bind(updater);
    updater.download = (onEvent) => {
      const task = download(onEvent);
      if (!cancelled) {
        cancelled = true;
        expect(controller.cancel()).toBe(true);
      }
      return task;
    };
    await controller.refresh(false);
    const statuses = named('setStatus').map((call) => call[1]);
    expect(statuses).toEqual([
      '更新到 0.2',
      '正在更新：准备',
      '正在更新：下载 0.0 MB',
      '正在更新：下载 0%',
      '正在更新：下载 1%',
      '更新到 0.2',
    ]);
    expect(progress.snapshot()?.cancelled).toBe(true);
    expect(ui.calls.at(-1)).toEqual(['setStatus', '更新到 0.2', true]);
  });

  it('installs through the updater after the data snapshot and leaves the host stopped', async () => {
    updater.script = 'complete';
    ui.answers = [true];
    void controller.refresh(false);
    await updater.installed;
    expect(updater.installs).toBe(1);
    expect(hostSteps).toEqual(['stop']);
    expect(dataDirReads).toBe(1);
    expect(progress.snapshot()?.stage).toBe('install');
  });
});

describe('update results', () => {
  it('shows a waiting result once and clears it', async () => {
    keepResult(roots.updatesRoot, { outcome: 'Updated', version: NEW, message: '已更新到 0.2' });
    await controller.showResult();
    await controller.showResult();
    expect(ui.calls).toEqual([['info', 'Dailybot 更新', '已更新到 0.2']]);
    expect(readResult(roots.updatesRoot)).toBeNull();
  });

  it('restores the result line at launch and keeps it through an automatic check that finds nothing', async () => {
    keepResult(roots.updatesRoot, { outcome: 'RolledBack', version: NEW, message: 'long' });
    controller.showResultLine();
    found = null;
    await controller.refresh(false);
    expect(ui.calls).toEqual([
      ['setStatus', '更新到 0.2 失败，已回退', false],
      ['setStatus', '更新到 0.2 失败，已回退', false],
    ]);
  });

  it('states the token after it is saved or cleared and drops the kept result line', async () => {
    keepResult(roots.updatesRoot, { outcome: 'RolledBack', version: NEW, message: 'long' });
    controller.showResultLine();
    controller.refreshTokenStatus();
    token = null;
    controller.refreshTokenStatus();
    found = null;
    token = TOKEN;
    await controller.refresh(false);
    expect(ui.calls.slice(1)).toEqual([
      ['setStatus', '自动更新：已设置令牌', false],
      ['setStatus', '自动更新未设置', false],
      ['setStatus', '已是最新版本', false],
    ]);
  });
});
