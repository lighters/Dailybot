import { defineConfig } from 'vite';
import { DEV_PORT } from './src/service/paths.js';
export default defineConfig({ root: 'web', build: { outDir: '../dist/web', emptyOutDir: true },
  server: { proxy: { '/api': `http://127.0.0.1:${process.env.DAILYBOT_PORT ?? DEV_PORT}` } } });
