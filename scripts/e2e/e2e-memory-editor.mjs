import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base));
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const marker = '合成周报采用三段式';

async function openScope(scope) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  if (scope === 'shared') {
    await page.goto(`${base}/#settings/memory`);
  } else {
    await page.goto(base);
    await page.locator('.bot-item[aria-label^="打开 会议助手"]').click();
    await page.locator('.bot-heading').filter({ hasText: '会议助手' }).click();
    await page.locator('.panel-link').filter({ hasText: '记忆' }).click();
  }
  return page;
}

async function enterDraft(page, content, when) {
  await page.getByRole('textbox', { name: '记住什么', exact: true }).fill(content);
  await page.getByRole('textbox', { name: '什么时候用（可选）', exact: true }).fill(when);
}

async function saveVersion(page, version) {
  const response = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/memories/'));
  await page.getByRole('button', { name: `保存 · 第 ${version} 版`, exact: true }).click();
  return response;
}

async function openEditor(page, scope, content) {
  const row = page.locator(scope === 'bot' ? '.memory-entry' : '.settings-memory .settings-row').filter({ hasText: content });
  await row.getByRole('button', { name: scope === 'bot' ? '编辑记忆' : '编辑', exact: true }).click();
}

try {
  for (const scope of ['bot', 'shared']) {
    const a = await openScope(scope);
    await a.getByRole('button', { name: '添加记忆', exact: true }).click();
    await enterDraft(a, marker, '写周报时');
    await a.getByRole('button', { name: '保存记忆', exact: true }).click();
    await a.locator('.memory-form').waitFor({ state: 'detached' });
    const b = await openScope(scope);
    await openEditor(a, scope, marker);
    await openEditor(b, scope, marker);
    await enterDraft(a, '甲保存的正文', '甲保存的条件');
    assert.equal((await saveVersion(a, 2)).status(), 200);
    await enterDraft(b, '乙待合并的正文', '乙待合并的条件');
    const stale = await saveVersion(b, 2);
    assert.equal(stale.status(), 409);
    assert.equal(stale.request().postDataJSON().expectedRevision, 1);
    await b.locator('form [role="alert"]').filter({ hasText: '已在别处更新' }).waitFor();
    assert.equal(await b.getByRole('textbox', { name: '记住什么', exact: true }).inputValue(), '乙待合并的正文');
    assert.equal(await b.getByRole('textbox', { name: '什么时候用（可选）', exact: true }).inputValue(), '乙待合并的条件');
    assert.equal(await b.getByRole('button', { name: '保存 · 第 2 版' }).isDisabled(), true);
    await b.getByRole('button', { name: '取消', exact: true }).click();
    await openEditor(b, scope, '甲保存的正文');
    assert.equal(await b.getByRole('textbox', { name: '什么时候用（可选）', exact: true }).inputValue(), '甲保存的条件');
    await enterDraft(b, '合并完成的正文', '合并完成的条件');
    const saved = await saveVersion(b, 3);
    assert.equal(saved.status(), 200);
    assert.equal(saved.request().postDataJSON().expectedRevision, 2);
    assert.equal((await saved.json()).revision, 3);
    await b.getByText('合并完成的正文', { exact: true }).waitFor();
    await a.close();
    await b.close();
  }
} finally {
  await browser.close();
}
