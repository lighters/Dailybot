import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-18: 助手详情 → 连接 → 选择群或文档 → 粘贴链接或 ID. A real Feishu app cannot be used here, so the browser is
// told Feishu is connected and given the host's answers for the list and the link check (shapes from routes.ts);
// the page, the picker and its states are the real app. Usage: node e2e-grant-by-link.mjs <out dir>. Exits 1 on a
// failed rule.
const outDir = process.argv[2];
if (!outDir) {
  console.error('用法：e2e-grant-by-link.mjs <outDir>');
  process.exit(2);
}
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const DOC = 'doxcnAJ9VRRJqVMYZ1MyKnavXWe';
const GOOD = `https://acme.feishu.cn/docx/${DOC}`;
const BAD = 'https://acme.feishu.cn/docx/doxcnZZZZZZZZZZZZZZZZZZZZZZ';
const REFUSED = [
  '飞书拒绝了：应用打不开这篇文档。请在文档右上角“…→ 更多 → 添加文档应用”里加入本应用，',
  '并确认应用已开通 docx:document:readonly',
].join('');
const CHECK_DELAY_MS = 800;
const SHARED_TITLE = '文档 · 共享来的周报';
// Under the phone breakpoint a smaller field makes iOS Safari zoom the page on focus.
const PHONE_INPUT_PX = '16px';
const LISTED = [
  { id: 'chat:oc_1', name: '群 · 周会群', private: true, url: '' },
  { id: 'page:doxcnRootRootRootRootRootRo', name: '文档 · 应用云空间里的周报', private: true, url: '' },
];
const report = { base, viewports: [], failures: [] };
const fail = (viewport, rule, detail) => report.failures.push({ viewport, rule, detail });
const VIEWPORTS = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1000 }],
  ['phone', { width: 375, height: 812 }],
];

// Synthetic Feishu connector responses only: real Feishu app credentials cannot be used in E2E.
async function stub(page, checks) {
  await page.route('**/api/bots/*/connectors', async route => {
    const real = await (await route.fetch()).json();
    const account = { login: 'ou_test', name: 'Dailybot 测试应用' };
    const install = { account, status: 'connected', installedAt: '2026-10-22T00:00:00Z' };
    const connectors = real.connectors.map(entry => (entry.id === 'feishu' ? { ...entry, install } : entry));
    await route.fulfill({ json: { connectors, grants: { feishu: { resources: [], titles: {}, writable: [] } } } });
  });
  // Saving answers like routes.ts: the grant with the title stored next to each id, and which ids a write tool may
  // name (Feishu sends to chats only, so documents are read-only).
  await page.route('**/api/bots/*/connectors/feishu', async route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: { resources: [], titles: {}, writable: [] } });
    const { resources } = route.request().postDataJSON();
    const titles = Object.fromEntries(resources.filter(id => id === `page:${DOC}`).map(id => [id, SHARED_TITLE]));
    const writable = resources.filter(id => id.startsWith('chat:'));
    await route.fulfill({ json: { resources, titles, writable } });
  });
  await page.route('**/api/connectors/feishu/resources?page=1', route =>
    route.fulfill({ json: { items: LISTED, hasMore: false } }));
  await page.route('**/api/connectors/feishu/resources/check', async route => {
    const { input } = route.request().postDataJSON();
    checks.push(input);
    if (input.trim() === GOOD) {
      // Slow enough to see the busy state: 检查中… and 保存 disabled.
      await new Promise(resolve => setTimeout(resolve, CHECK_DELAY_MS));
      await route.fulfill({ json: { resource: { id: `page:${DOC}`, name: SHARED_TITLE, private: true, url: GOOD } } });
    } else {
      await route.fulfill({ status: 400, json: { error: REFUSED } });
    }
  });
}

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  for (const [name, viewport] of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
    try {
      const page = await ctx.newPage();
      const errors = [];
      const checks = [];
      const expectedRefusals = [];
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => {
        if (m.type() !== 'error') return;
        const text = m.text();
        const locationUrl = m.location()?.url ?? '';
        let locationPath = '';
        try {
          if (locationUrl) locationPath = new URL(locationUrl).pathname;
        } catch {
          locationPath = '';
        }
        const match = expectedRefusals.find(
          entry =>
            entry.consoleMatched === 0 &&
            locationPath === entry.path &&
            text.includes(`status of ${entry.status}`),
        );
        if (match) {
          match.consoleMatched += 1;
          return;
        }
        errors.push(locationUrl ? `${text} (${locationUrl})` : text);
      });
      await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      await stub(page, checks);
      await page.goto(base);
      await page.waitForSelector('.chat-header');
      await page.locator('.bot-heading').click();
      await page.locator('.panel-link', { hasText: '外部应用与服务' }).click();
      await page.getByRole('heading', { name: '连接', exact: true }).waitFor();
      const choose = page.getByRole('button', { name: '选择群或文档' });
      await choose.click();
      const picker = page.locator('.connector-picker');
      const input = picker.getByRole('textbox', { name: '粘贴新版文档、知识库链接、文档 ID 或群 ID', exact: true });
      await input.waitFor();
      const run = { name, viewport, errors, checks };
      if ((await picker.count()) !== 1) fail(name, 'one-picker', await picker.count());
      if (!await picker.evaluate(el => el.matches(':focus-within'))) fail(name, 'focus-enters-picker');
      run.inputFontSize = await input.evaluate(node => getComputedStyle(node).fontSize);
      if (name === 'phone' && run.inputFontSize !== PHONE_INPUT_PX) fail(name, 'phone-input-16px', run.inputFontSize);
      await picker.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(outDir, `grant-by-link-picker-${name}.png`) });

      // A link the app cannot open: the reason is shown under the input and the input keeps what was pasted.
      await input.fill(BAD);
      const checkPath = '/api/connectors/feishu/resources/check';
      expectedRefusals.push({ path: checkPath, status: 400, consoleMatched: 0 });
      const badResponsePromise = page.waitForResponse(
        response => new URL(response.url()).pathname === checkPath && response.request().method() === 'POST',
      );
      await picker.getByRole('button', { name: '加入列表' }).click();
      const badResponse = await badResponsePromise;
      run.refusedStatus = badResponse.status();
      if (badResponse.status() !== 400) fail(name, 'refused-status-400', badResponse.status());
      const alert = page.locator('.connector-picker [role="alert"]');
      await alert.waitFor();
      run.refused = {
        alert: (await alert.innerText()).trim(),
        kept: await input.inputValue(),
        describedBy: (await input.getAttribute('aria-describedby')) === (await alert.getAttribute('id')),
      };
      if (!run.refused.describedBy) fail(name, 'error-described-by', run.refused);
      if (!run.refused.alert.includes('添加文档应用')) fail(name, 'refusal-shown', run.refused.alert);
      if (run.refused.kept !== BAD) fail(name, 'input-kept-on-failure', run.refused.kept);
      await page.screenshot({ path: join(outDir, `grant-by-link-refused-${name}.png`) });

      // A link it can open: listed first and ticked, the input cleared, the error gone, nothing saved yet.
      await input.fill(`  ${GOOD} `);
      run.errorClearedOnEdit = (await alert.count()) === 0;
      if (!run.errorClearedOnEdit) fail(name, 'error-cleared-on-edit', true);
      await picker.getByRole('button', { name: '加入列表' }).click();
      const busy = picker.getByRole('button', { name: '检查中…' });
      await busy.waitFor();
      const saveBtn = picker.getByRole('button', { name: '保存' });
      run.busy = { disabled: await busy.isDisabled(), saveDisabled: await saveBtn.isDisabled() };
      if (!run.busy.disabled || !run.busy.saveDisabled) fail(name, 'busy-while-checking', run.busy);
      await page.screenshot({ path: join(outDir, `grant-by-link-checking-${name}.png`) });
      const added = page.getByRole('checkbox', { name: SHARED_TITLE });
      await added.waitFor();
      run.added = {
        checked: await added.isChecked(),
        input: await input.inputValue(),
        alerts: await alert.count(),
        first: (await page.locator('.connector-picker-list label').first().innerText()).trim(),
      };
      if (!run.added.checked) fail(name, 'added-is-ticked', run.added);
      if (run.added.input !== '' || run.added.alerts !== 0) fail(name, 'cleared-on-success', run.added);
      if (!run.added.first.includes('共享来的周报')) fail(name, 'added-listed-first', run.added.first);
      run.horizontalScroll = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      if (run.horizontalScroll) fail(name, 'no-horizontal-scroll', true);
      if (errors.length) fail(name, 'no-page-errors', errors);
      await page.screenshot({ path: join(outDir, `grant-by-link-added-${name}.png`) });

      // Saved: the row names the document by its title, and reopening the picker shows the unlisted grant the same way.
      await saveBtn.click();
      await picker.waitFor({ state: 'detached' });
      if (!await choose.evaluate(el => el.matches(':focus'))) fail(name, 'return-focus-after-save');
      const row = page.locator('.connector-row', { hasText: '飞书' });
      run.savedLine = (await row.locator('small').innerText()).trim();
      if (!run.savedLine.includes(SHARED_TITLE) || run.savedLine.includes(DOC)) {
        fail(name, 'saved-line-shows-title', run.savedLine);
      }
      // A document has no write tool: the line says 可读取 although Feishu can send to chats.
      if (!run.savedLine.startsWith('可读取')) fail(name, 'document-is-read-only', run.savedLine);
      await page.getByRole('button', { name: '选择群或文档' }).click();
      const reopened = page.getByRole('checkbox', { name: SHARED_TITLE });
      await reopened.waitFor();
      await page.getByRole('checkbox', { name: LISTED[0].name }).waitFor();
      const labels = await page.locator('.connector-picker-list label').allInnerTexts();
      run.reopened = { checked: await reopened.isChecked(), labels };
      if (!run.reopened.checked || labels.some(label => label.includes(DOC))) {
        fail(name, 'reopened-shows-title', run.reopened);
      }
      await page.screenshot({ path: join(outDir, `grant-by-link-saved-${name}.png`) });
      await picker.getByRole('button', { name: '取消', exact: true }).click();
      if (!await choose.evaluate(el => el.matches(':focus'))) fail(name, 'return-focus-after-cancel');
      report.viewports.push(run);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(join(outDir, 'grant-by-link-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify(report.failures));
process.exit(report.failures.length ? 1 : 0);
