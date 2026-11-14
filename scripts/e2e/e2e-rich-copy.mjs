import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openApplication } from '../../dist/server/app/bootstrap.js';
import { createHttpServer } from '../../dist/server/api/routes.js';

// Use pw-local node and its module-path; launch only the matching managed headless Chromium with a fresh context.
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const output = resolve(process.argv[2] ?? '/tmp/dailybot-rich-copy-evidence');
await mkdir(output, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-rich-copy-'));
let app;
let server;
let browser;
let context;
const errors = [];
const report = {
  provider: 'Faux fixture; no model requests',
  managedChromium: true,
  clipboardIsolation: 'headless-process-isolated',
  realClipboard: true,
  previousClipboardRead: false,
  passed: false,
  errors,
};
try {
  app = await openApplication({ dataDir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app, { dataDir });
  const bot = app.bots.list().find(value => value.isMain);
  assert.ok(bot);
  const content = '# 合成验收纪要\n\n| 决策 | 负责人 | 期限 |\n|---|---|---|\n| 暂缓上线 | 待核 | 待核 |' +
    '\n\n来源：[合成材料](https://example.com/source)\n\n<script>window.copyInjected=true</script>' +
    '\n<img src=x onerror="window.copyInjected=true">';
  const task = app.tasks.send(bot.botId, '生成合成纪要，仅用于剪贴板验收', 'rich-copy-e2e');
  app.tasks.finish(task.taskId, 'succeeded', content);
  await server.listen({ host: '127.0.0.1', port: 0 });
  const origin = server.listeningOrigin;
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await context.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.locator('.rail-results').click();
  const region = page.locator('.results-panel[aria-label="已保存成果"]');
  await region.waitFor();
  await region.locator('.results-candidates > summary').click();
  const candidate = region.locator('.results-candidates .result-entry').filter({ hasText: '合成验收纪要' });
  await candidate.getByRole('button', { name: '历史与管理', exact: true }).click();
  await page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  const panel = page.locator('.side-panel');
  await panel.getByRole('button', { name: '复制全文', exact: true }).click();
  await panel.getByRole('button', { name: '已复制', exact: true }).waitFor();
  // Read only after our button wrote the synthetic reply; never inspect the previous clipboard contents.
  const copied = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    const item = items.find(value => value.types.includes('text/html'));
    if (!item) return { types: items.flatMap(value => [...value.types]), html: '', plain: '' };
    return {
      types: [...item.types], html: await (await item.getType('text/html')).text(),
      plain: await (await item.getType('text/plain')).text(),
    };
  });
  assert.ok(copied.types.includes('text/html'));
  assert.ok(copied.types.includes('text/plain'));
  assert.equal(copied.plain, content);
  assert.match(copied.html, /<h[1-6][^>]*>合成验收纪要<\/h[1-6]>/u);
  assert.ok(copied.html.includes('<table'));
  assert.ok(copied.html.includes('https://example.com/source'));
  assert.ok(copied.html.includes('待核'));
  assert.ok(!/<script|<img/iu.test(copied.html));
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.id = 'rich-copy-paste-target';
    target.contentEditable = 'true';
    target.setAttribute('role', 'textbox');
    target.setAttribute('aria-label', '合成富文本粘贴验收');
    target.style.cssText = 'position:fixed;inset:60px 80px;background:white;color:black;padding:24px;z-index:99999;overflow:auto';
    document.body.append(target);
  });
  const target = page.getByRole('textbox', { name: '合成富文本粘贴验收' });
  await target.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  await target.locator('table').waitFor();
  assert.equal(await target.locator('h1,h2,h3,h4,h5,h6').first().textContent(), '合成验收纪要');
  assert.equal(await target.locator('table tbody tr td').nth(1).textContent(), '待核');
  assert.equal(await target.locator('a').getAttribute('href'), 'https://example.com/source');
  assert.equal(await target.locator('script,img').count(), 0);
  assert.equal(await page.evaluate(() => Boolean(window.copyInjected)), false);
  assert.deepEqual(errors, []);
  await target.screenshot({ path: join(output, 'rich-copy-pasted.png') });
  Object.assign(report, {
    types: copied.types,
    exactPlainText: true,
    headingPreserved: true,
    tablePreserved: true,
    sourceLinkPreserved: true,
    uncertainFieldsPreserved: true,
    escapedModelHtml: true,
    pasteIntoContentEditable: true,
    passed: true,
  });
  console.log(JSON.stringify({ ok: true, output }));
} catch (error) {
  report.error = String(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'rich-copy.json'), `${JSON.stringify(report, null, 2)}\n`);
  await context?.close();
  await browser?.close();
  await server?.close();
  await app?.close();
  await rm(dataDir, { recursive: true, force: true });
}
