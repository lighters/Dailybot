// Compare each compiled chunk against both of its HTTP representations, including late-rewritten imports.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.DAILYBOT_E2E_BASE;
assert(base && new URL(base).hostname === '127.0.0.1', 'Use pnpm e2e e2e-web-assets.mjs');
const root = 'dist/web/assets';
const assets = readdirSync(root).filter(file => /\.(js|css)$/.test(file));
assert(assets.some(name => name.startsWith('index-') && name.endsWith('.js')));
assert(assets.some(name => name.endsWith('.css')));
let plain = 0;
let compressed = 0;
for (const file of assets) {
  const expected = readFileSync(join(root, file));
  for (const encoding of ['identity', 'gzip']) {
    const response = await fetch(`${base}/assets/${file}`, { headers: { 'accept-encoding': encoding } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /\bimmutable\b/);
    assert.equal(response.headers.get('vary'), 'Accept-Encoding');
    assert.match(response.headers.get('content-type'), file.endsWith('.css') ? /text\/css/ : /javascript/);
    const packed = encoding === 'gzip' && expected.length >= 1024;
    assert.equal(response.headers.get('content-encoding'), packed ? 'gzip' : null, file);
    assert(expected.equals(Buffer.from(await response.arrayBuffer())), file + ' decoded bytes differ from build');
    const size = Number(response.headers.get('content-length'));
    assert(size > 0);
    if (encoding === 'gzip') compressed += size;
    else plain += size;
  }
}
assert(compressed < plain);
console.log({ files: assets.length, plain, compressed });
