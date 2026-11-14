import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const F = new URL('../../tests/fixtures/', import.meta.url).pathname;

mkdirSync(out, { recursive: true });
const errors = [];
const failures = [];
const results = { errors, failures };

async function getJson(path) {
  const res = await fetch(`${base}${path}`);
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return res.json();
}

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
async function openPage(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', err => errors.push(String(err)));
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return { ctx, p };
}

try {
  const { ctx: dCtx, p: d } = await openPage({ width: 1280, height: 720 });
  try {
    await d.goto(base);
    await d.waitForSelector('.bot-item');
    await d.click('.bot-item[aria-label^="打开 研究助手"]');
    await d.click('.bot-heading');
    await d.click('.panel-group-heading:has(h3:has-text("资料")) .panel-more');
    await d.waitForSelector('.library-panel .library-file-input', { state: 'attached' });
    results.hint = await d.$eval('.library-import-hint', e => e.textContent.trim());
    if (!results.hint.includes('.pdf / .docx')) failures.push('missing-import-hint');

    // 1. A text PDF through the Library tab.
    await d.setInputFiles('.library-panel .library-file-input', F + 'sample.pdf');
    await d.waitForSelector('.library-import-preview');
    results.pdfPreview = await d.$eval('.library-import-preview', e => e.textContent);
    if (!results.pdfPreview.includes('sample.pdf') || !results.pdfPreview.includes('PDF')) {
      failures.push('pdf-preview-mismatch');
    }
    await d.click('.library-import-preview button.details-primary');
    await d.waitForSelector('.library-row:has-text("sample.pdf")');
    await d.click('.library-row:has-text("sample.pdf")');
    await d.waitForSelector('.library-document');
    await d.waitForTimeout(200);
    results.pdfCard = {
      document: await d.$eval('.library-document', e => e.textContent),
      download: await d.$eval('.library-note-actions a', e => [e.textContent, e.getAttribute('href')]),
    };
    await d.screenshot({ path: `${out}/library-document-pdf-desktop-20261018.png` });
    if (!results.pdfCard.document.includes('PDF')) failures.push('pdf-card-missing-kind');
    if (!results.pdfCard.download[1]?.includes('/download')) failures.push('pdf-card-missing-download-href');

    // 2. A scanned (text-less) PDF is refused with a reason.
    await d.setInputFiles('.library-panel .library-file-input', F + 'no-text.pdf');
    await d.waitForSelector('.library-import-preview');
    await d.click('.library-import-preview button.details-primary');
    await d.waitForSelector('.library-error');
    results.scanError = await d.$eval('.library-error', e => e.textContent);
    await d.screenshot({ path: `${out}/library-document-scan-error-desktop-20261018.png` });
    if (!results.scanError.includes('没有可提取的文字')) failures.push('scan-error-unexpected');
    await d.click('.library-import-preview button:has-text("取消")');

    // 3. A Word file through the Library tab as well.
    await d.setInputFiles('.library-panel .library-file-input', F + 'sample.docx');
    await d.waitForSelector('.library-import-preview');
    await d.click('.library-import-preview button.details-primary');
    await d.waitForSelector('.library-row:has-text("sample.docx")');
    results.pdfPreviewText = await d.$eval('.details-note-content', e => e.textContent.slice(0, 40));
    await d.click('.library-row:has-text("sample.docx")');
    await d.waitForFunction(
      () => document.querySelector('.library-document')?.textContent.includes('Word'),
      null,
      { timeout: 10000 },
    );
    results.docxCard = await d.$$eval('.library-document', els => els.map(e => e.textContent));
    await d.waitForFunction(() => {
      const text = document.querySelector('.library-context-line')?.textContent ?? '';
      return text.includes('sample.pdf') && text.includes('sample.docx');
    });
    results.contextLine = await d.$eval('.library-context-line', e => e.textContent);
    if (!results.docxCard.some(text => text?.includes('Word'))) failures.push('docx-card-missing-kind');
    if (!results.contextLine.includes('sample.pdf') || !results.contextLine.includes('sample.docx')) {
      failures.push('context-line-missing-docs');
    }

    // 4. The original file downloads as the same bytes.
    const details = await getJson(`/api/bots/${seed.research}/details`);
    const pdfNote = details.library.find(n => n.document?.kind === 'pdf');
    const docxNote = details.library.find(n => n.document?.kind === 'docx');
    if (!pdfNote || !docxNote) failures.push('persisted-docs-missing');
    if (pdfNote) {
      const dl = await fetch(`${base}/api/bots/${seed.research}/library/${pdfNote.id}/download`);
      if (!dl.ok) throw new Error(`GET download: ${dl.status}`);
      results.download = {
        status: dl.status,
        type: dl.headers.get('content-type'),
        bytes: (await dl.arrayBuffer()).byteLength,
        expected: pdfNote.document?.bytes,
      };
      if (results.download.bytes <= 0 || results.download.bytes !== results.download.expected) {
        failures.push('download-byte-mismatch');
      }
    }

    // 5. A task sent now carries both documents in its frozen snapshot.
    await d.fill('#chat-composer', '合成检查：这两份资料各讲了什么？');
    await d.click('.composer-bottom > button');
    let run;
    for (let i = 0; i < 40; i++) {
      const chat = await getJson(`/api/bots/${seed.research}/chat`);
      run = chat.tasks.find(t => t.prompt.startsWith('合成检查'));
      if (run && run.status === 'succeeded') break;
      await d.waitForTimeout(500);
    }
    const runFull = run ? await getJson(`/api/tasks/${run.taskId}`) : undefined;
    results.task = {
      status: run?.status,
      library: runFull?.libraryContext?.map(n => ({ title: n.title, chars: n.content.length, truncated: n.truncated })),
      snapshot: run?.librarySnapshot,
    };
    if (results.task.status !== 'succeeded') failures.push('task-not-succeeded');
    const titles = new Set((results.task.library ?? []).map(n => n.title));
    if (!titles.has('sample.pdf') || !titles.has('sample.docx')) failures.push('task-missing-docs');
    if (results.task.library?.some(n => n.chars <= 0)) failures.push('task-empty-doc-content');

    // 6. Editing a document note loads the full text, not the preview.
    await d.click('.library-note-actions button:has-text("编辑")');
    await d.waitForSelector('.library-editor textarea');
    results.editorLength = await d.$eval('.library-editor textarea', e => e.value.length);
    await d.click('.library-editor button:has-text("取消")');
    if (results.editorLength !== docxNote?.document?.characters || results.editorLength <= 0) {
      failures.push('editor-length-mismatch');
    }
  } finally {
    await dCtx.close();
  }

  // Mobile
  const { ctx: mCtx, p: m } = await openPage({ width: 375, height: 812 });
  try {
    await m.goto(base);
    await m.locator('.mobile-menu').waitFor();
    await m.locator('.mobile-menu').click();
    const bot = m.locator('.bot-item[aria-label^="打开 研究助手"]');
    await bot.waitFor();
    await bot.click();
    await m.click('.bot-heading');
    await m.click('.panel-group-heading:has(h3:has-text("资料")) .panel-more');
    await m.click('.library-row:has-text("sample.pdf")');
    await m.waitForSelector('.library-document');
    await m.waitForTimeout(200);
    await m.screenshot({ path: `${out}/library-document-mobile-20261018.png` });
    results.mobile = {
      horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    };
    if (results.mobile.horizontalScroll) failures.push('mobile-horizontal-scroll');
  } finally {
    await mCtx.close();
  }
} finally {
  await browser.close();
}

if (errors.length) failures.push(`pageerror:${errors.length}`);
writeFileSync(`${out}/library-documents-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
if (failures.length) process.exit(1);
