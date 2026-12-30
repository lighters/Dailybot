// A short-lived, headless guest. No host UI, account cookies, local preload, single-instance lock or updates.
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, session } from 'electron';
import { allowFeishuRequest, atDocument, guestDocument, type GuestExcerpt } from '../../../src/contracts/feishu-guest';
import { RESOURCE_INPUT_CHARACTERS } from '../../../src/contracts/work-link';
import { MATERIAL_TEXT_LIMIT } from '../../../src/contracts/work-material';

async function request() {
  let data = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    data += chunk;
    if (data.length > RESOURCE_INPUT_CHARACTERS) return;
  }
  if (guestDocument(data)) return data;
}

// Static selectors in a separate JS world. Never read script payloads, storage, clipboard or non-rendered blocks.
const VISIBLE_TEXT = `
(() => {
  const visible = e => e.checkVisibility({opacityProperty: true, visibilityProperty: true}) && e.getClientRects().length;
  const text = e => e?.innerText?.replace(/[\\u200B\\uFEFF]/gu, '').trim();
  const title = text([...document.querySelectorAll('h1')].find(visible));
  if (!title || title.length > 300) return;
  const help = location.hostname === 'www.feishu.cn' && location.pathname.startsWith('/hc/');
  const blocks = document.querySelectorAll(help ? '[contenteditable]' : '[data-block-type="text"]');
  const body = [...blocks].filter(visible).map(text).filter(Boolean).join('\\n').slice(0, ${MATERIAL_TEXT_LIMIT});
  if (body) return {title, body, url: location.origin + location.pathname};
})()`;

async function extract(url: string) {
  const guest = session.fromPartition('public-guest', { cache: false });
  guest.setPermissionCheckHandler(() => false);
  guest.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  guest.on('will-download', event => event.preventDefault());
  guest.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !allowFeishuRequest(url, details.url, details.resourceType === 'mainFrame') });
  });
  const window = new BrowserWindow({
    show: false, width: 1080, height: 970, focusable: false,
    webPreferences: {
      session: guest, nodeIntegration: false, sandbox: true, contextIsolation: true, devTools: false,
      disableDialogs: true, backgroundThrottling: false,
    },
  });
  const page = window.webContents;
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-attach-webview', event => event.preventDefault());
  try {
    // Feishu may show a guest interstitial before returning to the same URL.
    void page.loadURL(url).catch(() => {});
    let previous: GuestExcerpt | undefined;
    for (let n = 0; n < 32; n++) {
      await delay(500);
      if (page.isLoadingMainFrame() || !atDocument(url, page.getURL())) continue;
      const row: GuestExcerpt | undefined = await page.executeJavaScriptInIsolatedWorld(1001, [{ code: VISIBLE_TEXT }])
        .catch(() => undefined);
      if (row?.url !== url || !atDocument(url, page.getURL())) continue;
      if (row.title === previous?.title && row.body === previous.body) return row;
      previous = row;
    }
  } finally {
    window.destroy();
  }
}

export async function runPublicReader() {
  const dir = process.cwd();
  if (!basename(dir).startsWith('dailybot-guest-') || dir !== process.env.HOME) return app.exit(1);
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
  app.on('window-all-closed', () => {});
  app.on('login', (event, _contents, _details, _info, callback) => { event.preventDefault(); callback(); });
  const deadline = setTimeout(() => app.exit(1), 21000);
  try {
    const [url] = await Promise.all([request(), app.whenReady()]);
    const result = url && await extract(url);
    if (!result) return app.exit(1);
    process.stdout.write(JSON.stringify(result), () => app.quit());
  } catch {
    app.exit(1);
  } finally {
    clearTimeout(deadline);
  }
}
