import assert from 'node:assert/strict';
import { api, button, capture, runBrowser } from './market-browser.mjs';

const bot = (await api('/api/bots')).bots.find(item => item.isMain);
const endpoint = '/api/bots/' + bot.botId;
const old = '由小禾在周三前提交清单。';
const current = '清单顺延至周四，仍由小禾负责。';
const reason = '请补充预算的拍板人。';
let previous;

async function send(page, text, title) {
  const composer = page.locator('#chat-composer');
  await composer.fill(text + ' @' + title);
  await page.getByRole('option', { name: new RegExp(title) }).click();
  await page.locator('.app-source-chip', { hasText: title }).waitFor();
  const sent = page.waitForResponse(response => response.url().endsWith(endpoint + '/messages'));
  await button(page, '发送消息').click();
  const response = await sent;
  assert.equal(response.status(), 202);
  return (await response.json()).taskId;
}

async function inspect(area) {
  await button(area, '核对行动项和决定').click();
  const panel = area.getByRole('region', { name: '会议原文核对' });
  await panel.getByText(current, { exact: true }).waitFor();
  assert(!(await panel.innerText()).includes('无需展示的段落'));
  assert((await panel.innerText()).includes('v5'));
  assert((await panel.innerText()).includes('待核'));
  const toggle = panel.locator('summary').filter({ hasText: '行动项 · 清单' });
  await toggle.click({ timeout: 3000 });
  await panel.getByText(current, { exact: true }).waitFor({ state: 'hidden' });
  await toggle.click();
  await panel.getByText(current, { exact: true }).waitFor();
  return panel;
}

async function compare(panel) {
  await panel.getByLabel('选择对照原文').selectOption(previous);
  await panel.getByText(old, { exact: true }).waitFor();
  const body = await panel.innerText();
  assert(body.includes('周三 → 周四'));
  assert(body.includes('v4') && body.includes('v5'));
  assert(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
}

async function desktop(page) {
  let requests = 0;
  page.on('request', request => { if (request.url().endsWith('/meeting-evidence')) requests++; });
  previous = await send(page, '整理上周例会行动项', '上周例会');
  await page.locator('#task-message-' + previous + '-assistant').waitFor();
  const latest = await send(page, '写一份本周例会纪要', '本周例会');
  const chat = page.locator('#task-message-' + latest + '-assistant');
  const open = button(chat, '打开本周例会纪要');
  await open.waitFor();
  assert.equal(requests, 0);
  const panel = await inspect(chat);
  await compare(panel);
  await capture(page, 'meeting-chat');
  await panel.getByText('记录使用情况', { exact: true }).click();
  await panel.getByLabel('使用判断').selectOption('edit');
  await panel.getByLabel('修改原因').fill(reason);
  await button(panel, '保存记录').click();
  await panel.getByText(reason, { exact: true }).waitFor();
  await button(chat, '收起核对').click();
  await open.click();
  const stage = page.locator('.page-stage');
  const edition = await inspect(stage);
  await edition.getByText(reason, { exact: true }).waitFor();
  await capture(page, 'meeting-edition');
  await button(stage, '历史与管理').click();
  const history = page.locator('.task-panel').filter({ has: page.getByText('历史与管理', { exact: true }) });
  await inspect(history);
  assert.equal(requests, 4);
}

async function phone(page) {
  const chat = page.locator('.message').filter({ has: button(page, '打开本周例会纪要') }).last();
  const panel = await inspect(chat);
  await compare(panel);
  await capture(page, 'meeting-mobile');
  await button(chat, '收起核对').click();
  await api('/__e2e/change-doc', 'POST', {});
  await button(chat, '核对行动项和决定').click();
  await panel.getByText(/原文已变化/u).waitFor();
  assert(!(await panel.innerText()).includes(current));
  assert(!(await panel.innerText()).includes('改稿后的保密内容'));
  await capture(page, 'meeting-version-changed');
  await button(chat, '收起核对').click();
  await api('/__e2e/restore-doc', 'POST', {});
  await inspect(chat);
  await api(endpoint + '/connectors/wecom', 'PUT', { resources: [] });
  await panel.waitFor({ state: 'hidden' });
  await button(chat, '核对行动项和决定').click();
  await panel.getByRole('alert').waitFor();
  assert(!(await panel.innerText()).includes(current));
  await capture(page, 'meeting-revoked');
}

await runBrowser([
  ['meeting-chat', 1280, 880, 'light', desktop],
  ['meeting-phone', 375, 812, 'dark', phone],
]);
