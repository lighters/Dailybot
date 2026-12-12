import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const out = process.argv[2];
const frozenRoot = 'docs/design/assets/2026-11-05-workspace-next-baseline';
const frozen = JSON.parse(await readFile(join(frozenRoot, 'frozen-sources.json'), 'utf8'));
const manifest = JSON.parse(await readFile(join(frozenRoot, 'manifest.json'), 'utf8'));
for (const [name, content] of Object.entries(frozen)) {
  const path = `docs/design/directions/${name}`;
  assert.equal(createHash('sha256').update(content).digest('hex'), manifest.files[path], `Frozen source changed: ${name}`);
}
const htmlPath = 'docs/design/directions/workspace-next.html';
frozen['workspace-next.html'] = await readFile(htmlPath, 'utf8');
assert.equal(createHash('sha256').update(frozen['workspace-next.html']).digest('hex'), manifest.files[htmlPath]);
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { toleranceCssPx: 1, frozenBaseline: true, measurements: [], failures: [], allowances: [
  'Authoring toolbar excluded from reference viewport; no product control removed.',
  'Unconfigured first-run renders .welcome-onboarding with 稍后设置 instead of .connect-card or .composer-meta.',
  'Main assistant pin and model warning represent real state; neutral account icon does not invent a user initial.',
  'The model description uses the current workspace-default copy on both sides for geometry. Frozen sources are unchanged.',
] };
const onboardingPairs = [
  ['onboarding-heading', '.welcome h1', '.welcome h1'], ['onboarding-avatar', '.welcome>.avatar', '.welcome>.avatar'],
  ['onboarding-identity', '.bot-heading', '.identity'],
];
const firstPairs = [
  ['heading', '.welcome h1', '.welcome h1'], ['avatar', '.welcome>.avatar', '.welcome>.avatar'],
  ['starters', '.starter-actions', '.starter-list'], ['identity', '.bot-heading', '.identity'],
  ['first-action', '.starter-actions button:first-child', '.starter-list button:first-child'],
];
const composerPairs = [
  ['composer', '.composer', '.composer'], ['input', '#chat-composer', '#prompt'],
];
const settingsPairs = [
  ['dialog', '.settings-dialog', '#settings-dialog'], ['pane', '.settings-pane', '.ws-content'],
  ['title', '#settings-section-title', '.ws-head h1'],
  ['description', '.settings-model-heading p', '.ws-head p'],
  ['add-action', '.settings-model-heading>.settings-button', '.ws-head>.ws-button'],
  ['close', '.settings-close', '.settings-close'],
];
async function measure(page, selector, text = false) {
  return page.locator(selector).first().evaluate((element, text) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = text ? range.getBoundingClientRect() : element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      font: style.font, color: style.color, borderRadius: style.borderRadius };
  }, text);
}
async function compare(product, reference, pairs, label) {
  for (const [name, actualSelector, expectedSelector] of pairs) {
    for (const text of ['heading', 'title', 'description'].includes(name) ? [false, true] : [false]) {
      const actual = await measure(product, actualSelector, text);
      const expected = await measure(reference, expectedSelector, text);
      const delta = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, actual[key] - expected[key]]));
      report.measurements.push({ label, name, text, actual, expected, delta });
      if (Object.values(delta).some(value => Math.abs(value) > 1)) report.failures.push({ label, name, text, delta });
    }
  }
}
try {
  for (const width of [1280, 1920, 375]) for (const theme of ['light', 'dark']) {
    const height = width === 1920 ? 1080 : 900;
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1,
      colorScheme: theme, reducedMotion: 'reduce' });
    await context.addInitScript(theme => { localStorage.setItem('dailybot.theme', theme); }, theme);
    try {
      const product = await context.newPage();
      await product.goto(base);
      const connectButton = product.locator('.welcome-onboarding-actions').getByRole('button', { name: '连接模型服务' });
      const skipButton = product.locator('.welcome-onboarding-actions').getByRole('button', { name: '稍后设置' });
      await connectButton.waitFor();
      await skipButton.waitFor();
      assert.equal(await product.locator('.connect-card').count(), 0, 'unconfigured first-run omits .connect-card');
      assert.equal(await product.locator('.simulation-strip').count(), 0, 'production first-run omits .simulation-strip');
      assert.equal(await product.locator('.composer-model-status').count(), 0, 'unconfigured mode omits footer note');
      const onboardingGeometry = await product.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        actions: [...document.querySelectorAll('.welcome-onboarding-actions button')].map(button => {
          const box = button.getBoundingClientRect();
          return { label: button.textContent?.trim(), height: box.height, width: box.width };
        }),
      }));
      assert.equal(onboardingGeometry.overflow, false, 'onboarding first-run has no horizontal overflow');
      assert.ok(onboardingGeometry.actions.every(action => action.height >= 44), 'onboarding actions meet 44px');
      const reference = await context.newPage();
      await reference.route('**/__workspace_reference/**', route => {
        const file = new URL(route.request().url()).pathname.split('/').at(-1);
        const contentType = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
        return route.fulfill({ body: frozen[file] ?? '', contentType });
      });
      await reference.goto(`${base}/__workspace_reference/workspace-next.html`);
      await reference.evaluate(theme => {
        const select = document.querySelector('#scenario');
        select.value = 'first';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        window.DailyPrototype.state.theme = theme;
        document.documentElement.dataset.theme = theme;
        window.DailyPrototype.render();
      }, theme);
      await reference.addStyleTag({ content: '.reviewbar,.review-toggle{display:none!important}#app{height:100dvh}' });
      await Promise.all([product.evaluate(() => document.fonts.ready), reference.evaluate(() => document.fonts.ready)]);
      const label = `${width}-${theme}`;
      await compare(product, reference, onboardingPairs, `onboarding-${label}`);
      for (const [page, kind] of [[product, 'product'], [reference, 'reference']]) {
        await page.screenshot({ path: join(out, `first-${kind}-${label}.png`), animations: 'disabled' });
      }
      await connectButton.click();
      await product.locator('#settings-section-title', { hasText: '模型服务' }).waitFor();
      await product.locator('.settings-close').click();
      await product.locator('.settings-dialog').waitFor({ state: 'detached' });
      await product.waitForFunction(() => document.activeElement?.textContent?.trim() === '连接模型服务');
      await skipButton.click();
      await product.locator('.starter-actions button:first-child').waitFor();
      assert.equal(await product.locator('.welcome-onboarding').count(), 0, 'skipping hides onboarding welcome');
      assert.equal(await product.locator('.connect-card').count(), 0, 'skipped welcome keeps .connect-card absent');
      await product.screenshot({ path: join(out, `first-skipped-product-${label}.png`), animations: 'disabled' });
      await compare(product, reference, firstPairs, `first-${label}`);
      await reference.addStyleTag({ content: '.composer-meta{display:none!important}' });
      await compare(product, reference, composerPairs, `composer-${label}`);
      await product.goto(`${base}/#settings/models`);
      await product.getByRole('button', { name: '添加服务', exact: true }).waitFor();
      await product.evaluate(() => document.fonts.ready);
      await reference.evaluate(() => window.DailyPrototype.openSettings('models'));
      // The old automatic-routing copy changes the intrinsic header width and wraps on narrow screens.
      // Check both strings before measuring the frozen layout with the same content as the product.
      const description = '连接模型服务，或为工作区指定默认模型。';
      const oldDescription = reference.locator('.ws-head p');
      assert.equal(await oldDescription.innerText(), 'Dailybot 根据任务档位，从已连接服务中自动选用模型。');
      assert.equal(await product.locator('.settings-model-heading p').innerText(), description);
      await oldDescription.evaluate((element, text) => { element.textContent = text; }, description);
      await compare(product, reference, settingsPairs, `models-${label}`);
      for (const [page, kind] of [[product, 'product'], [reference, 'reference']]) {
        await page.screenshot({ path: join(out, `models-${kind}-${label}.png`), animations: 'disabled' });
      }
    } finally { await context.close(); }
  }
  assert.deepEqual(report.failures, [], 'Every shared geometry/text range must match within one CSS pixel');
} finally {
  await writeFile(join(out, 'workspace-visual.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
