import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { copyResult, copyText } from '../web/src/TaskArtifacts';

const CONTENT = '# 合成验收纪要\n\n| 决策 | 负责人 | 期限 |\n|---|---|---|\n| 暂缓上线 | 待核 | 待核 |' +
  '\n\n来源：[合成材料](https://example.com/source)';

beforeEach(() => {
  vi.stubGlobal('ClipboardItem', class {
    readonly types: string[];
    constructor(private data: Record<string, Blob | Promise<Blob>>) { this.types = Object.keys(data); }
    async getType(type: string) { return this.data[type]; }
    static supports() { return true; }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../web/src/ResultDocument');
});

test('result copying writes safe rich HTML and the exact plain-text reply in one clipboard item', async () => {
  const written: ClipboardItem[] = [];
  const plain: string[] = [];
  const state = await copyResult({
    async write(items) { written.push(...items); },
    async writeText(value) { plain.push(value); },
  }, CONTENT + '\n\n<script>window.copyInjected=true</script>\n<img src=x onerror=alert(1)>');
  expect(state).toBe('copied');
  expect(plain).toEqual([]);
  expect(written).toHaveLength(1);
  expect(written[0].types).toEqual(['text/html', 'text/plain']);
  const html = await (await written[0].getType('text/html')).text();
  expect(html).toMatch(/<h[1-6][^>]*>合成验收纪要<\/h[1-6]>/u);
  expect(html).toContain('<table');
  expect(html).toContain('待核');
  expect(html).toContain('https://example.com/source');
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('<img');
  expect(await (await written[0].getType('text/plain')).text()).toBe(
    CONTENT + '\n\n<script>window.copyInjected=true</script>\n<img src=x onerror=alert(1)>',
  );
});

test.each(['missing-item', 'unsupported-html', 'missing-write', 'denied-write'])(
  'rich copy falls back truthfully for %s', async available => {
    const plain: string[] = [];
    if (available === 'missing-item') vi.stubGlobal('ClipboardItem', undefined);
    if (available === 'unsupported-html') vi.stubGlobal('ClipboardItem', class { static supports() { return false; } });
    if (available === 'denied-write') vi.stubGlobal('ClipboardItem', class { constructor() {} });
    const clipboard = {
      async writeText(value: string) { plain.push(value); },
      ...(available === 'missing-write' ? {} : { async write() { throw new Error('NotAllowedError'); } }),
    };
    expect(await copyResult(clipboard, CONTENT)).toBe('plain-copied');
    expect(plain).toEqual([CONTENT]);
  },
);

test('a failed rich and plain copy reports failure; ordinary copyText remains plain text', async () => {
  expect(await copyResult(undefined, CONTENT)).toBe('failed');
  expect(await copyResult({
    async write() { throw new Error('NotAllowedError'); },
    async writeText() { throw new Error('NotAllowedError'); },
  }, CONTENT)).toBe('failed');
  const plain: string[] = [];
  expect(await copyText({ async writeText(value) { plain.push(value); } }, CONTENT)).toBe('copied');
  expect(plain).toEqual([CONTENT]);
});

test('rich write starts in the click turn before its deferred HTML rendering resolves', async () => {
  let writeStarted = false;
  const copying = copyResult({
    async write(items) {
      writeStarted = true;
      expect(await (await items[0].getType('text/html')).text()).toContain('合成验收纪要');
    },
    async writeText() { throw new Error('Unexpected plain fallback'); },
  }, CONTENT);
  expect(writeStarted).toBe(true);
  expect(await copying).toBe('copied');
});

test.each(['render-failure', 'constructor-failure'])(
  'lazy HTML failure falls back without an unhandled rejection for %s', async failure => {
    vi.doMock('../web/src/ResultDocument', () => ({
      resultClipboardHtml() { throw new Error('Renderer unavailable'); },
    }));
    if (failure === 'constructor-failure') {
      vi.stubGlobal('ClipboardItem', class { constructor() { throw new Error('ClipboardItem denied'); } });
    }
    const plain: string[] = [];
    const copying = copyResult({
      async write(items) { await items[0].getType('text/html'); },
      async writeText(value) { plain.push(value); },
    }, CONTENT);
    expect(await copying).toBe('plain-copied');
    expect(plain).toEqual([CONTENT]);
    // Flush the same import used by the lazy Blob even when construction denied its consumer.
    await import('../web/src/ResultDocument');
  },
);
