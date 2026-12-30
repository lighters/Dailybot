import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
import { updateBudgetSettings } from '../../src/models/budget-settings.js';
import { DEFAULT_MAGPIE_BASE_URL } from '../../src/models/magpie.js';
import { configureNetwork } from '../../src/models/network.js';
import { casesFor, checkCase, checkLedger, liveOptions } from './checks.js';
import { localRefusal } from './fallback.mjs';
import { scenario } from './scenarios.mjs';

async function run(item, model, remaining, browser) {
  const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-eval-live-'));
  let auth, app, server, page;
  try {
    if (item.id === 'a05') auth = await localRefusal(model);
    app = await openApplication({ dataDir, delayMs: 1, testProviders: auth?.providers });
    updateBudgetSettings(app.store, { dailyLiveRequests: remaining, perTaskRequests: Math.min(10, remaining) });
    await app.models.connectMagpie(DEFAULT_MAGPIE_BASE_URL, undefined);
    if (auth) await auth.prepare(app);
    else app.models.updateModelPreference({ providerId: 'magpie', modelId: model });
    const status = await app.models.status();
    if (status.availability.mode !== 'live' || !auth && status.modelPreference?.modelId !== model) {
      throw new Error('所选模型不可用');
    }
    server = await createHttpServer(app, { dataDir, bindHost: '127.0.0.1' });
    const base = await server.listen({ host: '127.0.0.1', port: 0 });
    page = await browser.newPage({ viewport: { width: 1280, height: 870 }, locale: 'zh-CN', reducedMotion: 'reduce' });
    page.setDefaultTimeout(12_000);
    const result = await scenario(item, app, page, base);
    if (auth) result.authFailure = await auth.confirmed(app);
    const rows = app.store.db.prepare('SELECT status,provider,model_id,fallback_reason FROM calls ORDER BY rowid').all();
    checkLedger(item.id, rows, model, remaining);
    checkCase(item.id, result);
    return rows.length;
  } finally {
    if (app) {
      const counts = app.store.db.prepare(
        "SELECT count(*) AS total, count(*) FILTER(WHERE provider='magpie' AND status='done') AS live FROM calls",
      ).get();
      console.log(item.id, '请求记录', counts.total, '真实模型成功', counts.live);
      for (const task of app.tasks.active()) await app.cancelTask(task.taskId);
    }
    await page?.close();
    await server?.close();
    await app?.close();
    auth?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

const options = liveOptions(process.argv.slice(2));
const cases = await casesFor(options.ids);
if (!options.live) {
  console.log('预览，不启动浏览器或请求模型。执行时指定 --live --model <本机 Magpie 模型 ID> --requests <1–60>');
  for (const c of cases) console.log(c.id, c.title);
} else {
  configureNetwork();
  const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
  const browser = await chromium.launch({ headless: true });
  let remaining = options.requests;
  try {
    for (const item of cases) {
      if (remaining <= 0) throw new Error('已达请求上限，后续场景未运行');
      remaining -= await run(item, options.model, remaining, browser);
      console.log('✓', item.id, item.title);
    }
    console.log('已核对', cases.length, '项行为回执。内容质量须另行复核。');
  } catch (error) {
    console.error('已停止本批评测。', error.name === 'TimeoutError' ? '等待界面超时' : error.message.split('\n')[0].slice(0, 120));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
