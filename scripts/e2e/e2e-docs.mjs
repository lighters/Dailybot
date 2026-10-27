import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const F = new URL('../../tests/fixtures/', import.meta.url).pathname;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return p;
}
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.bot-item');
await d.click('.bot-item[aria-label^="打开 研究助手"]');
await d.click('.bot-heading');
await d.click('.panel-group-heading:has(h3:has-text("资料")) .panel-more');
await d.waitForSelector('.library-panel .library-file-input', { state: 'attached' });
results.hint = await d.$eval('.library-import-hint', (e) => e.textContent.trim());
// 1. A text PDF through the Library tab.
await d.setInputFiles('.library-panel .library-file-input', F + 'sample.pdf');
await d.waitForSelector('.library-import-preview');
results.pdfPreview = await d.$eval('.library-import-preview', (e) => e.textContent);
await d.click('.library-import-preview button.details-primary');
// The Library lists notes as rows; a row opens to the full card.
await d.click('.library-row:has-text("sample.pdf")');
await d.waitForSelector('.library-document');
await d.waitForTimeout(300);
results.pdfCard = {
  document: await d.$eval('.library-document', (e) => e.textContent),
  download: await d.$eval('.library-note-actions a', (e) => [e.textContent, e.getAttribute('href')]),
};
await d.screenshot({ path: `${out}/library-document-pdf-desktop-20261018.png` });
// 2. A scanned (text-less) PDF is refused with a reason.
await d.setInputFiles('.library-panel .library-file-input', F + 'no-text.pdf');
await d.waitForSelector('.library-import-preview');
await d.click('.library-import-preview button.details-primary');
await d.waitForSelector('.library-error');
results.scanError = await d.$eval('.library-error', (e) => e.textContent);
await d.screenshot({ path: `${out}/library-document-scan-error-desktop-20261018.png` });
await d.click('.library-import-preview button:has-text("取消")');
// 3. A Word file through the Library tab as well (the chat-side button makes a this-message attachment instead).
await d.setInputFiles('.library-panel .library-file-input', F + 'sample.docx');
await d.waitForSelector('.library-import-preview');
await d.click('.library-import-preview button.details-primary');
results.pdfPreviewText = await d.$eval('.details-note-content', (e) => e.textContent.slice(0, 40));
await d.click('.library-row:has-text("sample.docx")');
await d.waitForFunction(() => document.querySelector('.library-document')?.textContent.includes('Word'), null, { timeout: 10000 });
results.docxCard = await d.$$eval('.library-document', (els) => els.map((e) => e.textContent));
results.contextLine = await d.$eval('.library-context-line', (e) => e.textContent);
// 4. The original file downloads as the same bytes.
const details = await (await fetch(`${base}/api/bots/${seed.research}/details`)).json();
const pdfNote = details.library.find((n) => n.document?.kind === 'pdf');
const dl = await fetch(`${base}/api/bots/${seed.research}/library/${pdfNote.id}/download`);
results.download = {
  status: dl.status,
  type: dl.headers.get('content-type'),
  bytes: (await dl.arrayBuffer()).byteLength,
  expected: pdfNote.document.bytes,
};
// 5. A task sent now carries both documents in its frozen snapshot.
await d.fill('#chat-composer', '合成检查：这两份资料各讲了什么？');
await d.click('.composer-bottom > button');
let run;
for (let i = 0; i < 40; i++) {
  const chat = await (await fetch(`${base}/api/bots/${seed.research}/chat`)).json();
  run = chat.tasks.find((t) => t.prompt.startsWith('合成检查'));
  if (run && run.status === 'succeeded') break;
  await d.waitForTimeout(500);
}
// /chat lists tasks without model-only contexts and note text (presentChatTask); the task itself has them.
const runFull = run ? await (await fetch(`${base}/api/tasks/${run.taskId}`)).json() : undefined;
results.task = {
  status: run?.status,
  library: runFull?.libraryContext?.map((n) => ({ title: n.title, chars: n.content.length, truncated: n.truncated })),
  snapshot: run?.librarySnapshot,
};
// 6. Editing a document note loads the full text, not the preview.
await d.click('.library-note-actions button:has-text("编辑")');
await d.waitForSelector('.library-editor textarea');
results.editorLength = await d.$eval('.library-editor textarea', (e) => e.value.length);
await d.click('.library-editor button:has-text("取消")');
// Mobile
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.bot-item');
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 研究助手"]');
await m.click('.bot-heading');
await m.click('.panel-group-heading:has(h3:has-text("资料")) .panel-more');
await m.click('.library-row:has-text("sample.pdf")');
await m.waitForSelector('.library-document');
await m.waitForTimeout(300);
await m.screenshot({ path: `${out}/library-document-mobile-20261018.png` });
results.mobile = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
writeFileSync(`${out}/library-documents-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
