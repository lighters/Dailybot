import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SHARED_MEMORY_MAX_ENTRIES } from '../../dist/server/contracts/memory.js';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const report = { synthetic: true, checks: [], errors: [] };
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const read = async path => (await fetch(`${base}${path}`)).json();

// Commit on the real host, then drop only the browser's receipt. No fake successful mutation response.
async function loseReceipt(page, path, loseAt = 1) {
  const posts = [];
  await page.route(url => url.pathname === path, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts.push(route.request().postDataJSON());
    const response = await route.fetch();
    assert.equal(response.ok(), true);
    if (posts.length === loseAt) return route.abort('failed');
    return route.fulfill({ response });
  });
  return posts;
}
async function sharedForm(page, content) {
  await page.getByRole('button', { name: '添加记忆', exact: true }).click();
  await page.locator('.settings-memory textarea').fill(content);
  return page.getByRole('button', { name: '保存记忆', exact: true });
}
try {
  if (!process.env.DAILYBOT_E2E_MEMORY_CAPACITY_ONLY) for (const width of [1280, 1920, 375]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    const marker = `合成记忆重试 ${width}`;
    await page.goto(`${base}/#settings/memory`);
    const posts = await loseReceipt(page, '/api/memories');
    const save = await sharedForm(page, marker);
    await save.click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.locator('.settings-memory textarea').inputValue(), marker);
    await save.click();
    await save.waitFor({ state: 'detached' });
    assert.equal(posts.length, 2);
    assert.equal(posts[0].requestId, posts[1].requestId, 'lost receipt retry must reuse the original intent');
    let memories = (await read('/api/memories')).memories.filter(item => item.content === marker);
    assert.equal(memories.length, 1, 'one saved memory after retry');
    await (await sharedForm(page, marker)).click();
    await save.waitFor({ state: 'detached' });
    assert.notEqual(posts[2].requestId, posts[0].requestId, 'a new form after success is a new intent');
    memories = (await read('/api/memories')).memories.filter(item => item.content === marker);
    assert.equal(memories.length, 2);
    await page.screenshot({ path: join(out, `memory-retry-shared-${width}.png`), animations: 'disabled' });
    report.checks.push(`${width}: shared receipt loss retries once; a new form has a new identity`);
    await page.unrouteAll({ behavior: 'wait' });

    const first = `合成导入首项 ${width}`, second = `合成导入次项 ${width}`;
    const imported = await loseReceipt(page, '/api/memories', 2);
    await page.getByRole('button', { name: '从其他 AI 导入', exact: true }).click();
    await page.getByLabel('粘贴回答', { exact: true }).fill(`${first}\n${second}`);
    await page.getByRole('button', { name: '整理', exact: true }).click();
    await page.getByRole('button', { name: '添加选中的 2 条', exact: true }).click();
    const retry = page.getByRole('button', { name: '添加选中的 1 条', exact: true });
    await retry.waitFor();
    await retry.click();
    await retry.waitFor({ state: 'detached' });
    assert.equal(imported.length, 3);
    assert.equal(imported[1].requestId, imported[2].requestId, 'only the uncertain import line is retried');
    const all = (await read('/api/memories')).memories;
    assert.equal(all.filter(item => item.content === first).length, 1);
    assert.equal(all.filter(item => item.content === second).length, 1);
    report.checks.push(`${width}: partially confirmed import retries the uncertain line without a duplicate`);
    await context.close();

    const botContext = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const botPage = await botContext.newPage();
    botPage.on('pageerror', error => report.errors.push(error.message));
    await botPage.goto(base);
    if (width === 375) await botPage.locator('.mobile-menu').click();
    await botPage.locator('.bot-item[aria-label^="打开 会议助手"]').click();
    await botPage.locator('.bot-heading').click();
    await botPage.locator('.panel-link', { hasText: '记忆' }).click();
    const path = `/api/bots/${seed.meeting}/memories`;
    const botPosts = await loseReceipt(botPage, path);
    await botPage.getByRole('button', { name: '添加记忆', exact: true }).click();
    const form = botPage.locator('.memory-form');
    await form.locator('textarea').fill(marker);
    await form.getByRole('button', { name: '保存记忆', exact: true }).click();
    await botPage.locator('.details-error').first().waitFor();
    await form.getByRole('button', { name: '保存记忆', exact: true }).click();
    await form.waitFor({ state: 'detached' });
    assert.equal(botPosts.length, 2);
    assert.equal(botPosts[0].requestId, botPosts[1].requestId);
    assert.equal((await read(`/api/bots/${seed.meeting}/details`)).memories.filter(item => item.content === marker).length, 1);
    await botPage.unrouteAll({ behavior: 'wait' });

    let hold = false, release;
    const gate = new Promise(done => { release = done; });
    const delayed = [];
    await botPage.route(url => url.pathname === `/api/bots/${seed.meeting}/details`, async route => {
      if (hold) await gate;
      await route.continue();
    });
    await botPage.route(url => url.pathname === path, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      delayed.push(route.request().postDataJSON());
      hold = true;
      const response = await route.fetch();
      await route.fulfill({ response });
    });
    try {
      await botPage.getByRole('button', { name: '添加记忆', exact: true }).click();
      await form.locator('textarea').fill(`${marker} 慢刷新`);
      await form.getByRole('button', { name: '保存记忆', exact: true }).click();
      await form.waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(delayed.length, 1, 'successful save closes before the held details response');
      assert.equal((await read(`/api/bots/${seed.meeting}/details`)).memories
        .filter(item => item.content === `${marker} 慢刷新`).length, 1);
    } finally { hold = false; release(); }
    await botPage.unrouteAll({ behavior: 'wait' });
    await botPage.locator('.memory-entry', { hasText: `${marker} 慢刷新` }).waitFor();
    assert.equal(await botPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await botPage.screenshot({ path: join(out, `memory-retry-bot-${width}.png`), animations: 'disabled' });
    report.checks.push(`${width}: bot receipt retry is idempotent and slow details cannot reopen a saved form`);
    if (width === 1280) {
      let failRead = false;
      const failurePosts = [];
      await botPage.route(url => url.pathname === `/api/bots/${seed.meeting}/details`, async route => {
        if (failRead) return route.fulfill({ status: 503, contentType: 'application/json',
          body: JSON.stringify({ error: '合成列表刷新失败' }) });
        return route.continue();
      });
      await botPage.route(url => url.pathname === path, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        failurePosts.push(route.request().postDataJSON());
        failRead = true;
        const response = await route.fetch();
        await route.fulfill({ response });
      });
      const content = `${marker} 刷新失败`;
      for (let attempt = 0; attempt < 2; attempt++) {
        await botPage.getByRole('button', { name: '添加记忆', exact: true }).click();
        await form.locator('textarea').fill(content);
        await form.getByRole('button', { name: '保存记忆', exact: true }).click();
        await form.waitFor({ state: 'detached' });
        await botPage.locator('.details-error', { hasText: '合成列表刷新失败' }).waitFor();
      }
      assert.equal(failurePosts.length, 2);
      assert.notEqual(failurePosts[0].requestId, failurePosts[1].requestId);
      assert.equal((await read(`/api/bots/${seed.meeting}/details`)).memories
        .filter(item => item.content === content).length, 2);
      report.checks.push('failed details refresh closes confirmed forms; a later identical form remains a new intent');
      await botPage.unrouteAll({ behavior: 'wait' });
    }
    await botContext.close();
  }
  const beforeFull = (await read('/api/memories')).memories.length;
  for (let index = beforeFull; index < SHARED_MEMORY_MAX_ENTRIES - 2; index++) {
    const response = await fetch(`${base}/api/memories`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: `合成容量占位 ${index}`, requestId: `capacity-fill-${index}` }),
    });
    assert(response.ok);
  }
  const fullPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await fullPage.goto(`${base}/#settings/memory`);
  const fullPosts = await loseReceipt(fullPage, '/api/memories', 2);
  await fullPage.getByRole('button', { name: '从其他 AI 导入', exact: true }).click();
  await fullPage.getByLabel('粘贴回答', { exact: true }).fill('合成满额导入甲\n合成满额导入乙');
  await fullPage.getByRole('button', { name: '整理', exact: true }).click();
  await fullPage.getByRole('button', { name: '添加选中的 2 条', exact: true }).click();
  const confirmLast = fullPage.getByRole('button', { name: '添加选中的 1 条', exact: true });
  await confirmLast.waitFor();
  assert.equal((await read('/api/memories')).memories.length, SHARED_MEMORY_MAX_ENTRIES);
  assert.equal(await confirmLast.isEnabled(), true, 'an uncertain write can be confirmed even after it filled capacity');
  await confirmLast.click();
  await confirmLast.waitFor({ state: 'detached' });
  assert.equal(fullPosts[1].requestId, fullPosts[2].requestId);
  assert.equal((await read('/api/memories')).memories.length, SHARED_MEMORY_MAX_ENTRIES);
  report.checks.push('capacity reached after a lost import receipt still permits idempotent confirmation');
  await fullPage.close();
  assert.deepEqual(report.errors, []);
} finally {
  await browser.close();
  await writeFile(join(out, 'memory-retry.json'), JSON.stringify(report, null, 2));
}
