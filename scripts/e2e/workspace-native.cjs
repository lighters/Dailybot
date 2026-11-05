const { app, BrowserWindow } = require('electron');
const { realpathSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { sep } = require('node:path');
const profile = process.env.DAILYBOT_UI_ACCEPTANCE_PROFILE;
if (!profile || !realpathSync(profile).startsWith(realpathSync(tmpdir()) + sep)) {
  throw new Error('Native UI acceptance requires a fresh temporary profile');
}
app.setPath('userData', profile);
app.whenReady().then(async () => {
  // Match the production remote-host window. No preload, service manager, updater or user profile is loaded.
  const window = new BrowserWindow({
    title: 'Dailybot · 隔离验收', width: 1280, height: 900, useContentSize: true,
    show: false, titleBarStyle: 'hiddenInset',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await window.loadURL(`${process.env.DAILYBOT_E2E_BASE}/?shell=desktop`);
});
app.on('window-all-closed', () => app.quit());
