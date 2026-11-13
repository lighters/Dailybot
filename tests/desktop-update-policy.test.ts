import { describe, expect, it } from 'vitest';
import {
  FeedFailure,
  classifyStatus,
  classifyUpdaterError,
  shouldNotify,
  statusMessage,
  updaterLogLine,
} from '../desktop/electron/src/updates/feed';
import {
  failureDisplay,
  keptLineUse,
  offer,
  ownPage,
  promptInfo,
  promptMessage,
  readNotes,
  resultLine,
  type KeptLine,
} from '../desktop/electron/src/updates/policy';
import type { Outcome, UpdateResult } from '../desktop/electron/src/updates/state';

const TARGET = '0.20261019.2';
const PREVIOUS = '0.20261019.1';
const NOTES =
  '本次更新\n· 顶栏只留助手身份：点名字打开一页式的助手详情。\n· 只有标题\n' +
  '完整更新记录：https://github.com/lighters/Dailybot-Releases/releases/tag/v0.20261021.4\n';
const PREVIOUSLY_FAILED = '这个版本上次更新失败并已回退。可以再试一次；如果仍然失败，会再次回退到当前版本。';

describe('update feed errors', () => {
  it('gives every category its Chinese status message', () => {
    expect(statusMessage('unauthorized')).toBe('更新服务暂时无法访问，请稍后重试');
    expect(statusMessage('network')).toBe('无法连接 GitHub，稍后自动重试');
    expect(statusMessage('notFound')).toBe('还没有发布的版本');
    expect(statusMessage('badManifest')).toBe('更新信息格式错误');
  });

  it('notifies a repeated error once', () => {
    expect(shouldNotify(null, 'network')).toBe(true);
    expect(shouldNotify('network', 'network')).toBe(false);
    expect(shouldNotify('network', 'unauthorized')).toBe(true);
  });

  it('classifies 401 and 403 as unauthorized and anything else as network with the status code', () => {
    expect(classifyUpdaterError({ statusCode: 401 })).toEqual({ category: 'unauthorized', status: 401 });
    expect(classifyUpdaterError({ statusCode: 403 })).toEqual({ category: 'unauthorized', status: 403 });
    expect(classifyUpdaterError({ statusCode: 502 })).toEqual({ category: 'network', status: 502 });
    expect(classifyUpdaterError(new Error('boom'))).toEqual({ category: 'network', status: null });
    expect(classifyUpdaterError({ statusCode: '401' })).toEqual({ category: 'network', status: null });
    expect(classifyUpdaterError(null)).toEqual({ category: 'network', status: null });
  });

  it('classifies 401 and 403 release responses as unauthorized', () => {
    expect(classifyStatus(401)).toBe('unauthorized');
    expect(classifyStatus(403)).toBe('unauthorized');
  });

  it('classifies a 404 release response as not found', () => {
    expect(classifyStatus(404)).toBe('notFound');
  });

  it('accepts 2xx release responses and treats other codes as network', () => {
    expect(classifyStatus(200)).toBeNull();
    expect(classifyStatus(502)).toBe('network');
  });

  it('passes a pre-flight failure through with its category and status and a fixed message', () => {
    const failure = new FeedFailure('unauthorized', 401);
    expect(classifyUpdaterError(failure)).toEqual({ category: 'unauthorized', status: 401 });
    expect(classifyUpdaterError(new FeedFailure('network', null))).toEqual({ category: 'network', status: null });
    expect(classifyUpdaterError(new FeedFailure('notFound', 404))).toEqual({ category: 'notFound', status: 404 });
    expect(failure.message).toBe(new FeedFailure('network', null).message);
  });

  // Rows read from the installed electron-updater 6.8.10 / builder-util-runtime 9.7.0 sources and confirmed by
  // probe 2 on a Mac. 401/403/500 and network failures are caught by the release pre-flight first; behind it the
  // updater reports them all as ERR_UPDATER_LATEST_VERSION_NOT_FOUND. Only rows found in the source are listed:
  // - statusCode: builder-util-runtime/out/httpExecutor.js:74-79 (HttpError sets statusCode and code HTTP_ERROR_<n>)
  // - ERR_UPDATER_LATEST_VERSION_NOT_FOUND: electron-updater/out/providers/PrivateGitHubProvider.js:74
  // - ERR_UPDATER_CHANNEL_FILE_NOT_FOUND: electron-updater/out/providers/PrivateGitHubProvider.js:29 and :38
  // - ERR_UPDATER_INVALID_UPDATE_INFO: electron-updater/out/providers/Provider.js:93 and :100
  // - ERR_UPDATER_INVALID_VERSION: electron-updater/out/AppUpdater.js:342 (and :215 for the running app's version)
  it('reduces electron-updater errors to the five feed categories', () => {
    const rows: Array<[{ code?: string; statusCode?: number }, ReturnType<typeof classifyUpdaterError>]> = [
      [{ statusCode: 401, code: 'HTTP_ERROR_401' }, { category: 'unauthorized', status: 401 }],
      [{ statusCode: 403, code: 'HTTP_ERROR_403' }, { category: 'unauthorized', status: 403 }],
      [{ statusCode: 500, code: 'HTTP_ERROR_500' }, { category: 'network', status: 500 }],
      [{ code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }, { category: 'notFound', status: null }],
      [{ code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }, { category: 'badManifest', status: null }],
      [{ code: 'ERR_UPDATER_INVALID_UPDATE_INFO' }, { category: 'badManifest', status: null }],
      [{ code: 'ERR_UPDATER_INVALID_VERSION' }, { category: 'badManifest', status: null }],
      [{ code: 'ECONNREFUSED' }, { category: 'network', status: null }],
      [{ code: 'constructor' }, { category: 'network', status: null }],
    ];
    for (const [error, expected] of rows) {
      expect(classifyUpdaterError(Object.assign(new Error('raw'), error)), JSON.stringify(error)).toEqual(expected);
    }
  });

  // Probe 2 on the Mac: an unparseable latest-mac.yml rejects checkForUpdates with js-yaml's YAMLException
  // (name and constructor "YAMLException", no code, no statusCode).
  it('classifies an unparseable latest-mac.yml as a bad manifest', () => {
    const yamlError = Object.assign(new Error('incomplete explicit mapping pair'), { name: 'YAMLException' });
    expect(classifyUpdaterError(yamlError)).toEqual({ category: 'badManifest', status: null });
    expect(classifyUpdaterError(Object.assign(new Error('raw'), { name: 'TypeError' }))).toEqual({
      category: 'network',
      status: null,
    });
  });
});

describe('update result lines', () => {
  const line = (outcome: Outcome) => {
    const result: UpdateResult = { outcome, version: TARGET, message: 'long message with paths' };
    return resultLine(result);
  };

  it('keeps tray lines short and only a failed apply offers a retry', () => {
    expect(line('Updated')).toEqual({ text: `已更新到 ${TARGET}`, retry: false });
    expect(line('RolledBack')).toEqual({ text: `更新到 ${TARGET} 失败，已回退`, retry: false });
    expect(line('RollbackIncomplete')).toEqual({ text: '回退未完成，见 Dailybot 窗口', retry: false });
    expect(line('ApplyFailed')).toEqual({ text: `更新到 ${TARGET} 失败，点此重试`, retry: true });
  });

  const kept = (retry: boolean): KeptLine => ({ text: 'line', retry, version: TARGET });

  it('keeps a result line through automatic checks until an update is offered', () => {
    expect(keptLineUse(kept(false), null, false, false)).toEqual({ kind: 'show', backsRetry: false });
    expect(keptLineUse(kept(false), { version: '0.20261019.9', skipped: false }, false, false)).toEqual({ kind: 'drop' });
    expect(keptLineUse(kept(false), null, true, false)).toEqual({ kind: 'drop' });
  });

  it('replaces a kept result line on token problems', () => {
    expect(keptLineUse(kept(true), null, false, true)).toEqual({ kind: 'drop' });
  });

  it('lets a skipped failed version back the retry entry of its own line only', () => {
    expect(keptLineUse(kept(true), { version: TARGET, skipped: true }, false, false)).toEqual({
      kind: 'show',
      backsRetry: true,
    });
    expect(keptLineUse(kept(true), { version: '0.20261019.8', skipped: true }, false, false)).toEqual({
      kind: 'show',
      backsRetry: false,
    });
    expect(keptLineUse(kept(false), { version: TARGET, skipped: true }, false, false)).toEqual({
      kind: 'show',
      backsRetry: false,
    });
    expect(keptLineUse(kept(true), null, false, false)).toEqual({ kind: 'show', backsRetry: false });
  });

  it('shows a failure in exactly one place', () => {
    expect(failureDisplay(true, true)).toBe('window');
    expect(failureDisplay(true, false)).toBe('window');
    expect(failureDisplay(false, true)).toBe('resultDialog');
    expect(failureDisplay(false, false)).toBe('errorDialog');
  });
});

describe('update offer', () => {
  it('offers a failed version again only on a manual check', () => {
    expect(offer(TARGET, null, false)).toBe('prompt');
    expect(offer(TARGET, PREVIOUS, false)).toBe('prompt');
    expect(offer(TARGET, TARGET, false)).toBe('skip');
    expect(offer(TARGET, TARGET, true)).toBe('retry');
    expect(offer('0.20261019.3', TARGET, false)).toBe('prompt');
  });
});

describe('release notes', () => {
  it('turns notes into titled highlights and the changes link', () => {
    expect(readNotes(NOTES)).toEqual({
      highlights: [
        { title: '顶栏只留助手身份', summary: '点名字打开一页式的助手详情。' },
        { title: '只有标题', summary: '' },
      ],
      changesUrl: 'https://github.com/lighters/Dailybot-Releases/releases/tag/v0.20261021.4',
    });
  });

  it('shows no commit subjects and no foreign link from older markdown notes', () => {
    const old = '## 本次更新\n\n- feat(web): something\n\n完整更新记录：[https://evil.example/x](https://evil.example/x)\n';
    expect(readNotes(old)).toEqual({ highlights: [], changesUrl: null });
    expect(readNotes(null)).toEqual({ highlights: [], changesUrl: null });
  });

  it('rejects links that are not the repository own pages', () => {
    for (const foreign of [
      'https://github.com/lighters/Dailybot.evil.com/x',
      'https://github.com/lighters/Dailybot/../../attacker/x',
      'http://github.com/lighters/Dailybot/x',
      'https://github.com/lighters/Dailybot/x?next=https://evil.example',
      'https://github.com/lighters/Dailybot/x#frag',
      'http:',
      'not a url',
    ]) {
      expect(ownPage(foreign), foreign).toBeNull();
      expect(readNotes(`完整更新记录：${foreign}`).changesUrl, foreign).toBeNull();
    }
    expect(ownPage('https://github.com/lighters/Dailybot-Releases/releases'))
      .toBe('https://github.com/lighters/Dailybot-Releases/releases');
    expect(ownPage('https://github.com/lighters/Dailybot/releases')).toBeNull();
  });
});

describe('update prompt', () => {
  it('mentions only a positive task count', () => {
    expect(promptInfo('2', '1', NOTES, 2, false).activeTasks).toBe(2);
    for (const unknownOrNone of [null, 0]) {
      expect(promptInfo('2', '1', null, unknownOrNone, true).activeTasks).toBeNull();
    }
    expect(promptInfo('2', '1', null, null, true).failedBefore).toBe(true);
  });

  it('says in the dialog text that a retried version failed before', () => {
    expect(promptMessage(promptInfo(TARGET, PREVIOUS, null, null, true), null)).toContain(PREVIOUSLY_FAILED);
    expect(promptMessage(promptInfo(TARGET, PREVIOUS, null, null, false), null)).not.toContain(PREVIOUSLY_FAILED);
  });

  it('mentions running tasks in the dialog text only when some are known', () => {
    const notes = '修复登录\n详情：https://github.com/lighters/Dailybot/blob/v0.20261019.2/changes/x.html';
    const withTasks = promptMessage(promptInfo(TARGET, PREVIOUS, notes, 2, false), notes);
    expect(withTasks).toContain(TARGET);
    expect(withTasks).toContain(notes);
    expect(withTasks).toContain('正在运行的 2 个任务会在重启后从原处继续');
    for (const unknownOrNone of [null, 0]) {
      expect(promptMessage(promptInfo(TARGET, PREVIOUS, notes, unknownOrNone, false), notes)).not.toContain('任务');
    }
    expect(promptMessage(promptInfo(TARGET, PREVIOUS, null, null, false), null)).toBe(`Dailybot ${TARGET} 已发布，可以立即更新。`);
  });
});

describe('updater errors in client.log', () => {
  const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

  it('keeps the message electron-updater logs, so a failed update can be diagnosed', () => {
    // AppUpdater.js:202 logs `Error: ${error.stack || error.message}` as a string.
    const logged = 'Error: Cannot find asset "Dailybot-0.20261023.3-arm64.dmg" in: []\n    at resolveFiles (x.js:85)';
    expect(updaterLogLine('error', logged, [TOKEN])).toBe(
      'electron-updater: error Error: Cannot find asset "Dailybot-0.20261023.3-arm64.dmg" in: [] at resolveFiles (x.js:85)',
    );
  });

  it('adds the error code when given an error object', () => {
    const error = Object.assign(new Error('Cannot find asset'), { code: 'ERR_UPDATER_ASSET_NOT_FOUND' });
    expect(updaterLogLine('error', error, [])).toBe('electron-updater: error ERR_UPDATER_ASSET_NOT_FOUND Error: Cannot find asset');
  });

  it('never writes the token, a bearer value or a GitHub token, and keeps one bounded line', () => {
    const message = `request failed\nAuthorization: Bearer ${TOKEN}\nurl https://x/?access_token=${TOKEN}`;
    const line = updaterLogLine('warn', `${message} github_pat_${'A'.repeat(40)} ${'x'.repeat(2000)}`, [TOKEN]);
    expect(line).not.toContain(TOKEN);
    expect(line).not.toContain('github_pat_A');
    expect(line).not.toContain('\n');
    expect(line).toContain('Bearer [已隐藏]');
    expect(line.length).toBeLessThanOrEqual(600);
  });

  it('reads a missing release asset as a bad manifest, not a network failure', () => {
    // electron-updater/out/providers/PrivateGitHubProvider.js:85
    const error = Object.assign(new Error('Cannot find asset'), { code: 'ERR_UPDATER_ASSET_NOT_FOUND' });
    expect(classifyUpdaterError(error).category).toBe('badManifest');
  });
});
