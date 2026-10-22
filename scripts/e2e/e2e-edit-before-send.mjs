import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R4-09: edit a connector card's text before sending. Host: connector-edit-host.mts (fake demo service).
// Arguments: the host's seed.json, the output directory. Exit code 1 when any rule fails.
const seed = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4409';
const EDITED = seed.draft.replace('1.4.2', '1.4.3').replace('请在测试环境验证后关闭这个 issue。', '请在周五前验证，通过后我来关闭。');
const LIMIT = 200;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const check = (name, rule, ok, detail) => {
  results[name].checks.push({ rule, ok, ...(detail === undefined ? {} : { detail }) });
  if (!ok) failures.push(`${name}: ${rule}`);
};
const setGrant = resources => fetch(`${base}/api/bots/${seed.main}/connectors/demo`, {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resources }),
});
const active = page => page.evaluate(() => {
  const element = document.activeElement;
  return element ? `${element.tagName.toLowerCase()}:${element.getAttribute('aria-label') ?? element.textContent?.trim()}` : '';
});

const runs = [['desktop', 1280, 800, 'light'], ['wide', 1920, 1080, 'light'], ['phone', 375, 812, 'light'], ['dark', 1280, 800, 'dark']];
for (const [name, width, height, colorScheme] of runs) {
  results[name] = { checks: [] };
  const context = await browser.newContext({ viewport: { width, height }, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(main => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', main);
  }, seed.main);
  await page.goto(base);
  const card = page.locator('.proposal-card', { hasText: `（${name}）` });
  await card.waitFor();
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const buttons = await card.locator('footer button').allInnerTexts();
  check(name, '待确认的卡依次是 确认发送 / 编辑 / 取消', JSON.stringify(buttons) === JSON.stringify(['确认发送', '编辑', '取消']), buttons);
  await card.screenshot({ path: `${out}/edit-${name}-1-pending.png` });
  const previewFont = await card.locator('.proposal-preview').evaluate((element, phone) => {
    const style = getComputedStyle(element);
    return phone ? style.fontFamily : `${style.fontFamily} ${style.fontSize}`;
  }, name === 'phone');

  // Keyboard only: 编辑 opens the editor with the focus in it.
  await card.getByRole('button', { name: '编辑' }).focus();
  await page.keyboard.press('Enter');
  const field = card.getByRole('textbox', { name: '修改要发送的正文' });
  await field.waitFor();
  await page.waitForTimeout(100);
  check(name, '打开编辑后焦点在文本框', (await active(page)) === 'textarea:修改要发送的正文', await active(page));
  check(name, '文本框初始是草稿', (await field.inputValue()) === seed.draft);
  const editing = await card.locator('footer button').allInnerTexts();
  check(name, '编辑中只有 确认发送 / 取消修改', JSON.stringify(editing) === JSON.stringify(['确认发送', '取消修改']), editing);
  const fontSize = await field.evaluate(element => getComputedStyle(element).fontSize);
  if (name === 'phone') check(name, '手机上文本框 16px', fontSize === '16px', fontSize);

  if (name === 'desktop') {
    await field.fill('长'.repeat(LIMIT + 1));
    const count = await card.locator('.proposal-edit-count').innerText();
    const disabled = await card.getByRole('button', { name: '确认发送' }).isDisabled();
    const expected = `已写 ${LIMIT + 1} / 上限 ${LIMIT} 字 · 超过上限，发送前请删减`;
    check(name, '超过上限时保留计数、说明原因且不能发送', count === expected && disabled, count);
    await card.screenshot({ path: `${out}/edit-${name}-2-over-limit.png` });
    // 取消修改 returns to the draft and gives the focus back to 编辑.
    await card.getByRole('button', { name: '取消修改' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    check(name, '取消修改后焦点回到 编辑', (await active(page)) === 'button:编辑', await active(page));
    check(name, '取消修改后显示原草稿', (await card.locator('.proposal-preview').innerText()).includes('1.4.2'));
    // Escape in the field leaves the edit (and only the edit), like 取消修改.
    await page.keyboard.press('Enter');
    await field.waitFor();
    await field.fill('改了一半');
    // An Escape that ends an input method's composition belongs to the input method: the edit stays.
    await page.evaluate(() => {
      const target = document.activeElement ?? document.body;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
      const ime = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      Object.defineProperty(ime, 'keyCode', { get: () => 229 });
      target.dispatchEvent(ime);
    });
    await page.waitForTimeout(150);
    check(name, '输入法组字时的 Escape 不结束编辑', (await field.count()) === 1 && (await field.inputValue()) === '改了一半');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    check(name, 'Escape 结束编辑、焦点回到 编辑', (await field.count()) === 0 && (await active(page)) === 'button:编辑', await active(page));
    await page.keyboard.press('Enter');
    await field.waitFor();
    check(name, '再次编辑从草稿开始', (await field.inputValue()) === seed.draft);
  }

  // The phone field is 16px on purpose (no iOS zoom on focus), so there only the family must match.
  const fontOf = locator => locator.evaluate((element, phone) => {
    const style = getComputedStyle(element);
    return phone ? style.fontFamily : `${style.fontFamily} ${style.fontSize}`;
  }, name === 'phone');
  results[name].fieldFont = await fontOf(field);
  check(name, '草稿预览与文本框同一字体', previewFont === results[name].fieldFont, [previewFont, results[name].fieldFont]);
  await field.fill(EDITED);
  const count = await card.locator('.proposal-edit-count').innerText();
  check(name, '计数写已写与上限', count === `已写 ${EDITED.trim().length} / 上限 ${LIMIT} 字`, count);
  await card.screenshot({ path: `${out}/edit-${name}-3-editing.png` });

  if (name === 'desktop') {
    // A refusal keeps the editor and the text: the grant is revoked, the send refused, then restored.
    await setGrant([]);
    await card.getByRole('button', { name: '确认发送' }).click();
    const alert = card.getByRole('alert');
    await alert.waitFor();
    check(name, '被拒时原因写在卡里', (await alert.innerText()).includes('不再授权'), await alert.innerText());
    check(name, '被拒时编辑框与改动都保留', (await field.inputValue()) === EDITED);
    await card.screenshot({ path: `${out}/edit-${name}-4-refused.png` });
    await setGrant(['acme/widgets']);
  }

  // Tab from the field reaches 确认发送; Enter sends.
  await field.focus();
  await page.keyboard.press('Tab');
  check(name, 'Tab 从文本框到 确认发送', (await active(page)) === 'button:确认发送', await active(page));
  await page.keyboard.press('Enter');
  await card.locator('.proposal-result', { hasText: '已按你的修改发送' }).waitFor();
  await page.waitForTimeout(200);
  check(name, '发送后编辑框消失', (await card.getByRole('textbox').count()) === 0);
  check(name, '发送后焦点在卡片上', (await active(page)).startsWith('article:'), await active(page));
  const removed = await card.locator('.proposal-diff-line.removed').allInnerTexts();
  const added = await card.locator('.proposal-diff-line.added').allInnerTexts();
  check(name, '对比标出删掉的行', removed.some(line => line.includes('1.4.2')), removed);
  check(name, '对比标出加上的行', added.some(line => line.includes('1.4.3')), added);
  const colors = await card.locator('.proposal-diff-line.added').first().evaluate(element => ({
    added: getComputedStyle(element).backgroundColor,
    box: getComputedStyle(element.parentElement).backgroundColor,
  }));
  results[name].diffColors = colors;
  check(name, '新增行与对比框底色不同', colors.added !== colors.box, colors);
  const diffFont = await fontOf(card.locator('.proposal-diff-line').first());
  check(name, '草稿、文本框与对比同一字体', diffFont === results[name].fieldFont, [diffFont, results[name].fieldFont]);
  await card.screenshot({ path: `${out}/edit-${name}-5-sent.png` });
  await page.screenshot({ path: `${out}/edit-${name}-6-screen.png` });

  if (name === 'desktop' && seed.libraryCard) {
    // Another kind of card, refused because it was settled elsewhere: the reason shows on the card and the card
    // is re-read from the host.
    const other = page.locator('.proposal-card', { hasText: '修复说明（合成）' });
    await other.scrollIntoViewIfNeeded();
    await fetch(`${base}/api/proposals/${seed.libraryCard}/dismiss`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    await other.getByRole('button', { name: '保存到资料' }).click();
    const alert = other.getByRole('alert');
    await alert.waitFor();
    await other.locator('.proposal-dismissed-note').waitFor();
    check(name, '其他卡被拒时原因写在卡里并刷新为已取消', (await alert.innerText()).length > 0, await alert.innerText());
    await other.screenshot({ path: `${out}/edit-${name}-7-other-refused.png` });
  }

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(name, '没有横向滚动', overflow <= 0, overflow);
  check(name, '没有页面错误', errors.length === 0, errors);
  await context.close();
}
await browser.close();

const comments = JSON.parse(readFileSync(seed.remote, 'utf8'));
const bodies = comments.map(comment => comment.body.replace(/\n\n<!-- dailybot:[0-9a-f-]{36} -->$/u, ''));
const received = { count: comments.length, allEdited: bodies.every(body => body === EDITED), bodies };
if (comments.length !== runs.length || !received.allEdited) failures.push('模拟服务收到的正文不是修改后的文字，或条数不对');
const report = { base, edited: EDITED, received, results, failures };
writeFileSync(`${out}/edit-before-send-e2e.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ received: received.count, allEdited: received.allEdited, failures }));
if (failures.length) process.exit(1);
