// The UpdateFeed and Updater ports on electron-updater's GitHub provider (private repository mode).
// Not unit-tested because it imports electron; probes 1 and 2 and the task 16 acceptance cover it.
import { net } from 'electron';
import {
  CancellationToken,
  autoUpdater,
  type Logger,
  type ProgressInfo,
  type UpdateDownloadedEvent,
} from 'electron-updater';
import type { DownloadEvent, Updater } from './apply';
import type { UpdateFeed } from './controller';
import { FeedFailure, classifyStatus, updaterLogLine } from './feed';

const FEED = { provider: 'github', owner: 'lighters', repo: 'Dailybot', private: true } as const;
// electron-updater's info messages carry asset URLs, so only this fixed line reaches the log. Warnings and errors
// go through updaterLogLine, which masks the token: without them a failed update could not be diagnosed.
const INFO_LINE = 'electron-updater: info';
const LATEST_RELEASE_URL = 'https://api.github.com/repos/lighters/Dailybot/releases/latest';
const GITHUB_JSON = 'application/vnd.github+json';
const CLIENT_NAME = 'Dailybot-desktop';
const PREFLIGHT_TIMEOUT_MS = 30_000;
const INSTALL_ERROR = 'the updater reported an error while installing';
const NO_DOWNLOADED_VERSION = 'the updater did not report the downloaded version';

/**
 * electron-updater wraps every failure of releases/latest as ERR_UPDATER_LATEST_VERSION_NOT_FOUND without the
 * status code, so a rejected token or an offline machine would read as "no release". The same request is made
 * here first and classified the way feed.rs did; the body is never read.
 */
async function checkLatestRelease(token: string): Promise<void> {
  let status: number;
  try {
    const response = await net.fetch(LATEST_RELEASE_URL, {
      headers: { Accept: GITHUB_JSON, Authorization: `Bearer ${token}`, 'User-Agent': CLIENT_NAME },
      signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS),
    });
    status = response.status;
    // Released unread so the connection is freed; a failed cancel loses nothing, the status is already known.
    void response.body?.cancel().catch(() => undefined);
  } catch {
    throw new FeedFailure('network', null);
  }
  const category = classifyStatus(status);
  if (category !== null) throw new FeedFailure(category, status);
}

function quietLogger(log: (line: string) => void, secrets: () => readonly string[]): Logger {
  return {
    info: () => log(INFO_LINE),
    warn: (message?: unknown) => log(updaterLogLine('warn', message, secrets())),
    error: (message?: unknown) => log(updaterLogLine('error', message, secrets())),
  };
}

/** `localFeed` is an acceptance build's generic feed on this Mac; it needs no token and has no releases/latest. */
export function electronUpdater(
  log: (line: string) => void,
  localFeed: string | null,
): { feed: UpdateFeed; updater: Updater } {
  let feedToken: string | null = null;
  autoUpdater.logger = quietLogger(log, () => (feedToken === null ? [] : [feedToken]));
  const feed: UpdateFeed = {
    async check(token) {
      feedToken = token;
      if (localFeed === null) {
        await checkLatestRelease(token);
        autoUpdater.setFeedURL({ ...FEED, token });
      } else {
        autoUpdater.setFeedURL({ provider: 'generic', url: localFeed });
      }
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
      const result = await autoUpdater.checkForUpdates();
      if (result === null || !result.isUpdateAvailable) return null;
      const { version, releaseNotes } = result.updateInfo;
      return { version, notes: typeof releaseNotes === 'string' ? releaseNotes : null };
    },
  };
  const updater: Updater = {
    download(onEvent: (event: DownloadEvent) => void) {
      const token = new CancellationToken();
      let received = false;
      let downloadedVersion: string | null = null;
      const receive = (): void => {
        if (received) return;
        received = true;
        onEvent({ kind: 'received' });
      };
      const onProgress = (info: ProgressInfo): void => {
        onEvent({ kind: 'chunk', bytes: info.delta, total: info.total > 0 ? info.total : null });
        if (info.total > 0 && info.transferred === info.total) receive();
      };
      // Emitted with the release's UpdateInfo before downloadUpdate resolves; it names what was really downloaded.
      const onDownloaded = (info: UpdateDownloadedEvent): void => {
        downloadedVersion = info.version;
        receive();
      };
      autoUpdater.on('download-progress', onProgress);
      autoUpdater.on('update-downloaded', onDownloaded);
      const done = autoUpdater
        .downloadUpdate(token)
        .finally(() => {
          autoUpdater.off('download-progress', onProgress);
          autoUpdater.off('update-downloaded', onDownloaded);
        })
        .then(() => {
          if (downloadedVersion === null) throw new Error(NO_DOWNLOADED_VERSION);
          return { version: downloadedVersion };
        });
      // Cancelling rejects downloadUpdate with a CancellationError, so `done` settles promptly.
      return { done, abort: () => token.cancel() };
    },
    quitAndInstall() {
      // With autoInstallOnAppQuit off, Squirrel.Mac only fetches and verifies the update inside this call, so a
      // signature or staging failure arrives afterwards as an 'error' event. The raw error is not passed on.
      // Registered only now so an earlier error is never read as an install failure; a synchronous throw removes it.
      return new Promise<void>((_resolve, reject) => {
        const onError = (): void => reject(new Error(INSTALL_ERROR));
        autoUpdater.once('error', onError);
        try {
          autoUpdater.quitAndInstall();
        } catch {
          autoUpdater.off('error', onError);
          reject(new Error(INSTALL_ERROR));
        }
      });
    },
  };
  return { feed, updater };
}
