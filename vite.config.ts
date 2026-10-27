import { defineConfig } from 'vite';
import { DEV_PORT, VITE_DEV_PORT } from './src/service/paths.js';
// strictPort: a dev server that moved to another port would fall outside RiskPaths.hostPorts.
export default defineConfig({ root: 'web', build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    port: VITE_DEV_PORT,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${process.env.DAILYBOT_PORT ?? DEV_PORT}` },
  } });
