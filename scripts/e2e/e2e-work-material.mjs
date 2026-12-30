import assert from 'node:assert/strict';
import { api, button, capture, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const attachments = async () => (await api(`/api/bots/${main.botId}/attachments`)).attachments;
const composer = page => page.locator('#chat-composer');
const hint = page => page.getByRole('group', { name: '草稿中的工作链接' });
const dialog = page => page.getByRole('dialog', { name: '本次附带原文' });
const issue = 'https://gitee.com/acme/public/issues/I987';

async function gitee(page) {
  const text = '请核对' + issue + '?from=secret，负责人是谁？';
  await composer(page).fill(text);
  await button(hint(page), '附原文').click();
  assert.equal(await dialog(page).getByRole('link').getAttribute('href'), issue);
  assert.deepEqual((await api('/__e2e/state')).gitee, []);
  const reading = page.waitForRequest(req => req.url().endsWith('/public-material'));
  await button(dialog(page), '读取公开内容').click();
  assert.deepEqual((await reading).postDataJSON(), { url: issue });
  await dialog(page).getByText('小林周五前补充示例。').waitFor();
  await dialog(page).getByText(/待处理.*不含评论/u).waitFor({ timeout: 4000 });
  assert.deepEqual(await attachments(), []);
  await capture(page, 'gitee-public');
  await button(dialog(page), '仅附到本次').click();
  await dialog(page).waitFor({ state: 'hidden' });
  assert.match(await composer(page).inputValue(), /^请核对附件《.*》，负责人是谁？$/u);
  const [record] = await attachments();
  assert(record.content.includes('公开快照') && record.content.includes(issue) && !record.content.includes('secret'));
  assert.deepEqual((await api('/__e2e/state')).gitee, ['/repos/acme/public/issues/I987']);
  await button(page, '移除 ' + record.title).click();
  await page.locator('.attachment-chips').waitFor({ state: 'hidden' });
  await composer(page).fill(issue.replace('public', 'missing'));
  await button(hint(page), '附原文').click();
  await button(dialog(page), '读取公开内容').click();
  await dialog(page).getByText(/无法公开读取/u).waitFor();
  await dialog(page).getByLabel('原文摘录').fill('不应产生附件');
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'hidden' });
  assert.deepEqual(await attachments(), []);
}

async function excerpt(page, name) {
  const url = name === 'wecom' ? 'https://doc.weixin.qq.com/doc/w3_weekly'
    : 'https://team.feishu.cn/docx/' + 'D'.repeat(27);
  await composer(page).fill(url + '?scode=secret');
  await button(hint(page), '附原文').click();
  assert.equal(await dialog(page).getByRole('link').getAttribute('href'), url);
  if (name === 'feishu') {
    assert.deepEqual((await api('/__e2e/state')).guestReads, []);
    await button(dialog(page), '读取公开内容').click();
    await dialog(page).getByText('更新范围见第二节。').waitFor();
    await dialog(page).getByText(/仅摘录访客可见/u).waitFor();
    await capture(page, 'feishu-public');
    assert.deepEqual((await api('/__e2e/state')).guestReads, [url]);
    assert.deepEqual(await attachments(), []);
    await button(dialog(page), '仅附到本次').click();
    await dialog(page).waitFor({ state: 'hidden' });
    const [preview] = await attachments();
    assert(preview.content.includes('访客') && preview.content.includes(url) && !preview.content.includes('secret'));
    assert.equal(await page.locator('.app-source-chip').count(), 0);
    await button(page, '移除 ' + preview.title).click();
    await page.locator('.attachment-chips').waitFor({ state: 'hidden' });
    await composer(page).fill(url + '?from=secret');
    await button(hint(page), '附原文').click();
    await button(dialog(page), '读取公开内容').click();
    await button(dialog(page), '改用手动摘录').click();
  } else {
    assert.equal(await button(dialog(page), '读取公开内容').count(), 0);
  }
  assert(await button(dialog(page), '仅附到本次').isDisabled());
  await dialog(page).getByLabel('资料名称').fill('例会摘录');
  await dialog(page).getByLabel('原文摘录').fill('本次决定周五验收。');
  await capture(page, 'excerpt-' + name);
  await button(dialog(page), '仅附到本次').click();
  await page.locator('.attachment-chips').waitFor();
  const [record] = await attachments();
  assert.equal(record.content.includes(url), true);
  assert.match(record.content, /手动摘录/u);
  assert(!record.content.includes('secret'));
  assert(!(await composer(page).inputValue()).includes('secret'));
  assert.equal(await page.locator('.app-source-chip').count(), 0);
  await button(page, '移除 例会摘录.txt').click();
  await page.locator('.attachment-chips').waitFor({ state: 'hidden' });
}
async function compare(page) {
  let last;
  for (const id of ['then', 'now']) {
    const url = 'https://gitee.com/acme/public/blob/main/' + id + '.md';
    await composer(page).fill('核对周会行动项 ' + url + '?ref=private');
    await button(hint(page), '附原文').click();
    await button(dialog(page), '读取公开内容').click();
    const preview = dialog(page).locator('.material-preview');
    await preview.getByText(/测试名单勿附带/u).waitFor();
    await dialog(page).getByLabel('附带范围').selectOption('1');
    await preview.getByText(/会议结论/u).waitFor();
    assert.doesNotMatch(await preview.innerText(), /测试名单勿附带|不应携带的草稿/u);
    await capture(page, 'selected-' + id);
    await button(dialog(page), '仅附到本次').click();
    await dialog(page).waitFor({ state: 'hidden' });
    const [record] = await attachments();
    assert.doesNotMatch(record.content, /测试名单勿附带|不应携带的草稿|private/u);
    await api('/__e2e/next/' + id, 'POST', {});
    const sent = page.waitForResponse(res => res.url().endsWith('/messages') && res.request().method() === 'POST');
    await button(page, '发送消息').click();
    const taskId = (await (await sent).json()).taskId;
    last = page.locator('#task-message-' + taskId + '-assistant');
    await last.getByText(/行动项：清单/u).waitFor();
  }
  await button(last, '核对行动项和决定').click();
  const review = last.getByRole('region', { name: '会议原文核对' });
  await review.getByText(/截止改为周四/u).waitFor();
  assert(!(await review.innerText()).includes('由小禾在周三'));
  await review.getByLabel('选择之前的会议附件').selectOption({ index: 1 });
  await review.getByText(/由小禾在周三/u).waitFor();
  assert.match(await review.innerText(), /周三 → 周四/u);
  assert.match(await review.innerText(), /小禾 \/ 小乔（两期不同，待核）/u);
  assert.doesNotMatch(await review.innerText(), /测试名单勿附带|不应携带的草稿/u);
  await capture(page, 'compare');
}
async function retry(page) {
  const path = '**/api/bots/' + main.botId + '/attachments';
  const ids = [];
  await page.route(path, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length > 1) return route.continue();
    assert((await route.fetch()).ok());
    await route.abort('failed');
  });
  await composer(page).fill('https://doc.weixin.qq.com/doc/w3_retry');
  await button(hint(page), '附原文').click();
  await dialog(page).getByLabel('原文摘录').fill('只应保存一次');
  await button(dialog(page), '仅附到本次').click();
  await dialog(page).getByRole('alert').waitFor();
  await button(dialog(page), '仅附到本次').click();
  await dialog(page).waitFor({ state: 'hidden' });
  assert.equal(ids.length, 2);
  assert.equal(ids[1], ids[0]);
  const files = await attachments();
  assert.equal(files.length, 1);
  await button(page, '移除 ' + files[0].title).click();
  await page.locator('.attachment-chips').waitFor({ state: 'hidden' });
}
await runBrowser([['gitee', 1280, 800, 'light', gitee]]);
await runBrowser([['wecom', 375, 667, 'dark', excerpt], ['feishu', 390, 844, 'light', excerpt]], { touch: true });
await runBrowser([['compare', 1280, 800, 'light', compare], ['retry', 390, 844, 'light', retry]]);
