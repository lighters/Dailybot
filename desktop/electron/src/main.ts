import { app } from 'electron';
import { autoUpdater } from 'electron-updater';

app.whenReady().then(() => autoUpdater.autoDownload);
