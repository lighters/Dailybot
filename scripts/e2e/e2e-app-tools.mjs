import assert from 'node:assert/strict';
import { api, button, capture, runBrowser } from './market-browser.mjs';

const bot = (await api('/api/bots')).bots.find(item => item.isMain);
const endpoint = '/api/bots/' + bot.botId;
const inspect = () => api('/__e2e/tools');
async function submit(page) {
  const sent = page.waitForResponse(response => response.url().endsWith(endpoint + '/messages'));
  await button(page, '发送消息').click();
  const response = await sent;
  assert.equal(response.status(), 202);
  const id = (await response.json()).taskId;
  const result = page.locator('#task-message-' + id + '-assistant');
  await result.getByText(/查到一条开放事项/).waitFor();
  await result.locator('.task-steps-summary').click();
  await result.getByText('查看 Gitee Issue', { exact: true }).waitFor();
  return result;
}
async function desktop(page) {
  const composer = page.locator('#chat-composer');
  await composer.fill('请查 Gitee 的项目状态，这是尚未发送的草稿');
  await composer.blur();
  await page.waitForTimeout(650);
  assert.deepEqual(await inspect(), { calls: 0, seen: [], reads: [] });
  await composer.fill('整理当前项目开放的事项。');
  const result = await submit(page);
  await result.getByText('加载应用读取工具', { exact: true }).waitFor();
  const { calls, seen, reads } = await inspect();
  assert.equal(calls, 3);
  assert.deepEqual(seen.map(s => [s.discovery, s.gitee, s.github]), [
    [true, false, false], [true, true, false], [true, true, false],
  ]);
  assert.deepEqual(reads, ['/repos/acme/widgets/issues']);
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name));
  assert.equal(loaded.some(url => /\/(?:MeetingEvidence|ResultPractice)-/u.test(url)), false);
  await capture(page, 'app-tools-on-demand');
}
async function phone(page) {
  await page.locator('#chat-composer').fill('整理 Gitee 的开放事项。');
  const result = await submit(page);
  assert.equal(await result.getByText('加载应用读取工具', { exact: true }).count(), 0);
  const { calls, seen, reads } = await inspect();
  assert.equal(calls, 5);
  assert.equal(seen[3].gitee, true);
  assert.equal(seen[3].github, false);
  assert.deepEqual(reads, Array(2).fill('/repos/acme/widgets/issues'));
  await capture(page, 'app-tools-direct');
}
await runBrowser([
  ['app-tools-on-demand', 1280, 800, 'light', desktop],
  ['app-tools-direct', 375, 812, 'dark', phone],
]);

