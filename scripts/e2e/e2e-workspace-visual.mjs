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
  'Real model status/local persistence footer replaces the prototype authoring disclaimer.',
  'Main assistant pin and model warning represent real state; neutral account icon does not invent a user initial.',
] };
const firstPairs = [
  ['heading', '.welcome h1', '.welcome h1'], ['avatar', '.welcome>.avatar', '.welcome>.avatar'],
  ['starters', '.starter-actions', '.starter-list'], ['identity', '.bot-heading', '.identity'],
  ['composer', '.composer', '.composer'], ['input', '#chat-composer', '#prompt'],
  ['connect', '.connect-card', '.connect-invite'], ['connect-action', '.connect-card button', '.connect-invite button'],
  ['first-action', '.starter-actions button:first-child', '.starter-list button:first-child'],
];
const settingsPairs = [
  ['dialog', '.settings-dialog', '#settings-dialog'], ['pane', '.settings-pane', '.ws-content'],
  ['title', '#settings-section-title', '.ws-head h1'],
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
    for (const text of name === 'heading' || name === 'title' ? [false, true] : [false]) {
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
    await context.addInitScript(theme => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.theme', theme);
    }, theme);
    try {
      const product = await context.newPage();
      await product.goto(base);
      await product.locator('.connect-card button').waitFor();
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
      await compare(product, reference, firstPairs, `first-${label}`);
      for (const [page, kind] of [[product, 'product'], [reference, 'reference']]) {
        await page.screenshot({ path: join(out, `first-${kind}-${label}.png`), animations: 'disabled' });
      }
      await product.goto(`${base}/#settings/models`);
      await product.getByRole('button', { name: '添加服务', exact: true }).waitFor();
      await reference.evaluate(() => window.DailyPrototype.openSettings('models'));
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
