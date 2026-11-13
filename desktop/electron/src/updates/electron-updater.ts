// Public update feed and installer ports; downloaded bundles still pass the existing signature and rollback checks.
// Electron and transport are supplied by the adapter tests; signed install recovery has separate acceptance evidence.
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
import { RELEASE_LATEST_API, RELEASE_NAME, RELEASE_OWNER } from '../../../../src/contracts/release';

const FEED = { provider: 'github', owner: RELEASE_OWNER, repo: RELEASE_NAME, private: false } as const;
// Keep URLs out of routine logs and redact credential-shaped strings from unexpected upstream errors.
const INFO_LINE = 'electron-updater: info';
const GITHUB_JSON = 'application/vnd.github+json';
const CLIENT_NAME = 'Dailybot-desktop';
const PREFLIGHT_TIMEOUT_MS = 30_000;
const INSTALL_ERROR = 'the updater reported an error while installing';
const NO_DOWNLOADED_VERSION = 'the updater did not report the downloaded version';

/** Read public release status first so offline and access failures cannot look like an empty feed. */
async function checkLatestRelease(): Promise<void> {
  let status: number;
  try {
    const response = await net.fetch(RELEASE_LATEST_API, {
      headers: { Accept: GITHUB_JSON, 'User-Agent': CLIENT_NAME },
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

function quietLogger(log: (line: string) => void): Logger {
  return {
    info: () => log(INFO_LINE),
    warn: (message?: unknown) => log(updaterLogLine('warn', message, [])),
    error: (message?: unknown) => log(updaterLogLine('error', message, [])),
  };
}

/** `localFeed` is an acceptance build's generic feed on this Mac; it needs no token and has no releases/latest. */
export function electronUpdater(
  log: (line: string) => void,
  localFeed: string | null,
): { feed: UpdateFeed; updater: Updater } {
  autoUpdater.logger = quietLogger(log);
  const feed: UpdateFeed = {
    async check() {
      if (localFeed === null) {
        await checkLatestRelease();
        autoUpdater.setFeedURL(FEED);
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
