import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { fixture: 'Persisted routine tasks and notifications, real inbox and seen endpoints; only response delivery delayed' };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await page.addInitScript(main => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', main);
  }, seed.main);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let loaded;
  const received = new Promise(resolve => { loaded = resolve; });
  let snapshot;
  await page.route('**/api/inbox', async route => {
    const response = await route.fetch();
    snapshot = await response.json();
    loaded();
    await gate;
    await route.fulfill({ response });
  });
  await page.goto(base);
  await received;
  await page.locator('#chat-composer').click();
  const before = await page.request.get(`${base}/api/inbox`).then(r => r.json());
  assert.equal(before.items.filter(item => item.botId === seed.main && item.unread).length, 2,
    'touch while loading cannot clear the unread snapshot');
  assert.equal(snapshot.items[0].taskId, seed.older, 'read row deliberately precedes unread rows');
  release();
  const link = page.getByRole('button', { name: '2 份计划结果 · 查看最新', exact: true });
  await link.waitFor();
  await link.click();
  await page.waitForFunction(id => document.activeElement?.id === `task-message-${id}-user`, seed.latest);
  await page.waitForFunction(async base => {
    const data = await fetch(`${base}/api/inbox`).then(r => r.json());
    return !data.items.some(item => item.botId === window.localStorage.getItem('dailybot.selected') && item.unread);
  }, base);
  assert.equal(await link.count(), 1, 'captured result stays available after seen refresh');
  await page.screenshot({ path: join(out, 'return-real-mixed.png') });
  await page.locator(`[data-bot-id="${seed.other}"]`).click();
  const single = page.getByRole('button', { name: '1 份计划结果 · 查看最新', exact: true });
  await single.waitFor();
  await single.click();
  await page.waitForFunction(id => document.activeElement?.id === `task-message-${id}-assistant`, seed.foreign);
  await page.locator(`[data-bot-id="${seed.main}"]`).click();
  await page.locator('#chat-composer').waitFor();
  assert.equal(await page.getByRole('button', { name: /份计划结果 · 查看最新/ }).count(), 0);
  report.passed = true;
} finally {
  writeFileSync(join(out, 'return-real-inbox.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
