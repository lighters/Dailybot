// Real React components with synthetic API data; no model, account, or business writes.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const report = { synthetic: true, states: [], errors: [] };
const harness = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConnectionRow, FreeModelCard } from '/src/ModelPanel.tsx';
import { ComputerSettingsView } from '/src/ComputerSettings.tsx';
import { MemorySettings } from '/src/MemorySettings.tsx';
import { SkillsSettings } from '/src/SkillsSettings.tsx';
import { MemorySection } from '/src/MemorySection.tsx';
import { LibraryPanel } from '/src/LibraryPanel.tsx';
import { SearchSettingsView } from '/src/SearchSettings.tsx';
import { ResultsPanel } from '/src/ResultsPanel.tsx';
import { ResultHistory } from '/src/ResultHistory.tsx';
import { QuestionCard } from '/src/QuestionCard.tsx';
import { DelegationPicker } from '/src/Delegation.tsx';
import '/src/styles.css';
import '/src/details.css';
const noop = () => {};
const yes = async () => true;
const stamp = '2026-11-06T10:00:00Z';
const bot = {
  botId: 'style-bot', ownerId: 'owner', name: '样式检查助手', purpose: '合成界面检查',
  profileVersion: 1, status: 'active', pinned: false, hidden: false, isMain: false,
  color: '#36d6bf', createdAt: stamp, updatedAt: stamp,
};
const task = {
  taskId: 'style-task', runId: 'run', botId: bot.botId, botSnapshot: bot, prompt: '合成资料',
  status: 'succeeded', phase: '已完成', revision: 1, history: [], maxRequests: 12,
  delayMs: 0, createdAt: stamp, updatedAt: stamp,
};
const result = {
  id: 'dlv:style-task', rootId: 'dlv:style-task', taskId: task.taskId, botId: bot.botId,
  title: '合成纪要', version: 1, createdAt: stamp, excluded: false,
};
const detail = { deliverable: result, versions: [result], response: '# 合成纪要', task };
const connection = {
  providerId: 'synthetic', name: '合成服务', status: 'disconnected',
  authTypes: [{ type: 'oauth', subscription: true }, { type: 'api_key' }],
};
window.fetch = async url => {
  const body = url.includes('/memories') ? { memories: [] } : url.includes('/skills') ? { skills: [] }
    : url.includes('/deliverables') ? detail : url.includes('/tasks') ? task : {};
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
};
const search = {
  providers: [{ id: 'exa', name: 'Exa', keyUrl: 'https://example.invalid', description: '合成服务' }],
  usage: { today: 0, dailyLimit: 10 }, overridden: false,
};
const computer = {
  hostname: 'synthetic.local', execution: 'ask', commandTimeoutMinutes: 5,
  unattendedApprovalMinutes: 1440, local: true, pending: 0, recent: [],
};
const question = {
  questionId: 'q', taskId: task.taskId, botId: bot.botId, title: '合成问题',
  questions: [
    { id: 'text', kind: 'text', prompt: '补充信息' },
    { id: 'choice', kind: 'choice', prompt: '选择格式', options: ['表格', '清单'] },
  ],
  status: 'pending', revision: 1, createdAt: stamp, updatedAt: stamp,
};
const cases = {
  oauth: <ConnectionRow connection={connection} busy={false}
    login={{ status: 'pending', providerId: 'synthetic', message: '等待授权', url: 'https://example.invalid' }}
    onLogin={noop} onApiKey={yes} onDisconnect={noop} onCallback={yes} onCancel={noop} />,
  free: <FreeModelCard free={{ available: true, status: 'disconnected' }} busy={false} onRedeem={yes} onDisconnect={noop} />,
  computer: <ComputerSettingsView data={computer} onChange={yes} />,
  memory: <MemorySettings />,
  skills: <SkillsSettings />,
  search: <SearchSettingsView state={search} editing="exa" busy={false} error=""
    onEdit={noop} onConnect={noop} onDisconnect={noop} onLimit={noop} />,
  library: <LibraryPanel botId={bot.botId} entries={[]} active={true} onRefresh={yes} />,
  botMemory: <MemorySection memories={[]} disabled={false} onAdd={yes} onEdit={yes} onDelete={yes} />,
  results: <ResultsPanel deliverables={[]} query="" onQuery={noop} onOpen={noop} bots={[bot]}
    filters={{ botId: '', from: '', to: '' }} onFilter={noop} onRefresh={noop} />,
  history: <ResultHistory result={result} initialDetail={detail}
    onBack={noop} onOpen={noop} onChanged={noop} onSchedule={noop} />,
  question: <QuestionCard question={question} onSettled={noop} />,
  delegation: <DelegationPicker bots={[bot]} draft="" busy={false} onSend={yes} onClose={noop} />,
};
const root = createRoot(document.getElementById('root'));
window.showStyleCase = name => root.render(
  <div className={['library', 'botMemory', 'results', 'history'].includes(name) ? 'side-panel' : 'settings-page'}>
    <div className="audit-frame" data-case={name}>{cases[name]}</div>
  </div>
);
window.styleCases=Object.keys(cases);
window.showStyleCase('oauth');
`;

const root = resolve('web');
const server = await createServer({
  configFile: false, root, server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'form-style-audit',
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== '/__styles') return next();
        res.setHeader('content-type', 'text/html');
        res.end('<meta name="viewport" content="width=device-width,initial-scale=1">'
          + '<style>body{padding:24px}.side-panel{width:100%!important}.audit-frame{max-width:900px;margin:auto}'
          + '.audit-frame .connector-form{min-width:0}</style>'
          + '<div id="root"></div><script type="module" src="/__style_audit.tsx"></script>');
      });
    },
    resolveId(id) { if (id === '/__style_audit.tsx') return resolve(root, '__style_audit.tsx'); },
    load(id) { if (id === resolve(root, '__style_audit.tsx')) return harness; },
  }],
});
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  for (const theme of ['light', 'dark']) for (const width of [1280, 1920, 375]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/__styles`);
    await page.waitForFunction(() => window.styleCases);
    for (const name of await page.evaluate(() => window.styleCases)) {
      await page.evaluate(name => { window.showStyleCase(name); }, name);
      await page.waitForFunction(name => document.querySelector('.audit-frame')?.dataset.case === name, name);
      if (name === 'oauth') await page.locator('.manual-auth summary').click();
      if (name === 'memory') await page.getByRole('button', { name: '添加记忆', exact: true }).click();
      if (name === 'skills') await page.getByRole('button', { name: '添加技能', exact: true }).click();
      if (name === 'library') await page.getByRole('button', { name: '添加资料笔记', exact: true }).click();
      if (name === 'botMemory') await page.getByRole('button', { name: '添加记忆', exact: true }).click();
      if (name === 'results') await page.locator('.results-filter-disclosure summary').click();
      const controls = await page.locator('.audit-frame input, .audit-frame textarea, .audit-frame select').evaluateAll(nodes => {
        const probe = document.createElement('span');
        probe.style.background = 'var(--bg)';
        probe.style.color = 'var(--text)';
        document.body.append(probe);
        const expected = getComputedStyle(probe);
        const background = expected.backgroundColor, color = expected.color;
        probe.remove();
        return nodes.filter(node => node.getBoundingClientRect().width > 1 && node.type !== 'file').map(node => {
          const style = getComputedStyle(node), rect = node.getBoundingClientRect();
          return { tag: node.tagName, type: node.type, width: rect.width, height: rect.height,
            background: style.backgroundColor, color: style.color, border: style.borderTopStyle,
            radius: style.borderRadius, themed: style.backgroundColor === background && style.color === color };
        });
      });
      for (const field of controls) {
        if (['checkbox', 'radio'].includes(field.type)) {
          assert.ok(field.width <= 24, `${name}/${theme}/${width}: choice control stretched to ${field.width}px`);
        } else {
          assert.notEqual(field.border, 'inset', `${name}/${theme}/${width}: native inset field`);
          assert.notEqual(field.radius, '0px', `${name}/${theme}/${width}: missing field shape`);
          assert.ok(field.themed || name === 'delegation', `${name}/${theme}/${width}: native field colors`);
        }
      }
      if (name === 'history') {
        const unstyled = await page.locator('.task-panel button').evaluateAll(nodes => nodes.filter(node => !node.className).length);
        assert.equal(unstyled, 0, 'history actions use shared styles');
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${name}: overflow`);
      report.states.push({ name, theme, width, controls });
      await page.screenshot({ path: resolve(out, `form-${name}-${theme}-${width}.png`), animations: 'disabled' });
    }
    await context.close();
  }
  assert.equal(report.errors.length, 0, 'no component errors');
} finally {
  await browser?.close();
  await server.close();
  await writeFile(resolve(out, 'form-styles.json'), JSON.stringify(report, null, 2));
}
console.log(`Verified ${report.states.length} rendered form states`);
