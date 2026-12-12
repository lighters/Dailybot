import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';
import { DEV_PORT, VITE_DEV_PORT } from './src/service/paths.js';
// strictPort: a dev server that moved to another port would fall outside RiskPaths.hostPorts.
export default defineConfig({ root: 'web', build: { outDir: '../dist/web', emptyOutDir: true },
  plugins: [{
    name: 'gzip-web-assets',
    apply: 'build',
    writeBundle({ dir }, bundle) {
      if (!dir) return;
      for (const name of Object.keys(bundle)) {
        if (!/^assets\/.+\.(css|js)$/.test(name)) continue;
        // Read final bytes after Vite has rewritten dynamic imports and preload URLs.
        const file = join(dir, name);
        const source = readFileSync(file);
        if (source.length < 1024) continue;
        writeFileSync(file + '.gz', gzipSync(source, { level: 9 }));
      }
    },
  }],
  server: {
    port: VITE_DEV_PORT,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${process.env.DAILYBOT_PORT ?? DEV_PORT}` },
  } });
