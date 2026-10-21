import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandCard } from '../../web/src/CommandCard';
import type { CommandRun } from '../../src/computer/commands';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// The chat's command card is styled by details.css; this renders it with the stylesheets of a git ref ("before")
// and of the working tree ("after"), so a type-size change there can be checked without a live command.
const [ref, out] = process.argv.slice(2);
const command: CommandRun = {
  id: 'cmd-1', taskId: 't1', runId: 't1', botId: 'main', origin: 'chat', command: 'npm install -g wecom-cli',
  cwd: '/Users/me', reason: '安装企微 CLI（合成）', status: 'pending_approval', output: '', outputTruncated: false,
  createdAt: '2026-10-21T15:00:00.000Z', updatedAt: '2026-10-21T15:00:00.000Z',
};
const markup = renderToStaticMarkup(createElement(CommandCard, {
  command, botName: 'Daily', local: true, onDecide: async () => {}, onStop: async () => {},
}));
const sheets = ['web/src/styles.css', 'web/src/details.css'];
const css = (source: 'before' | 'after') => sheets.map(path => {
  try {
    return source === 'after' ? readFileSync(path, 'utf8') : execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8' });
  } catch {
    return '';
  }
}).join('\n');
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const sizes: Record<string, string> = {};
for (const source of ['before', 'after'] as const) {
  for (const [name, width] of [['desktop', 1280], ['wide', 1920], ['phone', 375]] as const) {
    const page = await browser.newPage({ viewport: { width, height: 420 } });
    await page.setContent(`<!doctype html><style>${css(source)}</style><main style="padding:16px;max-width:760px">${markup}</main>`);
    await page.screenshot({ path: `${out}/command-card-${source}-${name}.png` });
    sizes[`${source}-${name}`] = await page.evaluate(() => [...document.querySelectorAll('[class^="command-card"]')]
      .map(node => `${node.className}:${getComputedStyle(node).fontSize}`).join(' '));
    await page.close();
  }
}
await browser.close();
writeFileSync(`${out}/command-card-sizes.json`, `${JSON.stringify(sizes, null, 2)}\n`);
console.log(JSON.stringify(sizes));
