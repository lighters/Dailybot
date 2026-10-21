// The UpdateFeed and Updater ports on electron-updater's GitHub provider (private repository mode).
// Not unit-tested because it imports electron; probes 1 and 2 and the task 16 acceptance cover it.
import { CancellationToken, autoUpdater, type Logger, type ProgressInfo } from 'electron-updater';
import type { DownloadEvent, Updater } from './apply';
import type { UpdateFeed } from './controller';

const FEED = { provider: 'github', owner: 'lighters', repo: 'Dailybot', private: true } as const;
// electron-updater's messages carry asset URLs and its error lines the raw error, which may hold the token:
// only this fixed line reaches the log.
const INFO_LINE = 'electron-updater: info';

function quietLogger(log: (line: string) => void): Logger {
  return {
    info: () => log(INFO_LINE),
    warn: () => undefined,
    error: () => undefined,
  };
}

export function electronUpdater(log: (line: string) => void): { feed: UpdateFeed; updater: Updater } {
  autoUpdater.logger = quietLogger(log);
  const feed: UpdateFeed = {
    async check(token) {
      autoUpdater.setFeedURL({ ...FEED, token });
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
      const receive = (): void => {
        if (received) return;
        received = true;
        onEvent({ kind: 'received' });
      };
      const onProgress = (info: ProgressInfo): void => {
        onEvent({ kind: 'chunk', bytes: info.delta, total: info.total > 0 ? info.total : null });
        if (info.total > 0 && info.transferred === info.total) receive();
      };
      autoUpdater.on('download-progress', onProgress);
      autoUpdater.on('update-downloaded', receive);
      const done = autoUpdater
        .downloadUpdate(token)
        .then(() => undefined)
        .finally(() => {
          autoUpdater.off('download-progress', onProgress);
          autoUpdater.off('update-downloaded', receive);
        });
      // Cancelling rejects downloadUpdate with a CancellationError, so `done` settles promptly.
      return { done, abort: () => token.cancel() };
    },
    quitAndInstall() {
      autoUpdater.quitAndInstall();
    },
  };
  return { feed, updater };
}
